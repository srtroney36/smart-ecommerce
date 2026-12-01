// Reading orders: the detail page, the list, and the processing queue (stage counts, cards, pick list).
import type { Ctx } from '../../context.ts';
import type { Tx } from '../../db/pool.ts';
import { notFound } from '../../lib/errors.ts';
import { normalizePhone } from '../../lib/phone.ts';
import { shopDay, shopDayStart } from '../../lib/time.ts';
import { deliveryRecord } from '../customers/service.ts';
import { economicsFor } from './economics.ts';
import { loadState } from './service.ts';
import { ACTIVE_STAGES, allowedActions, allowedParcelActions, outstanding, refundable, STAGE_SQL, STAGES, STOCK_IN_SQL, UNALLOCATED_SQL, WAITING_SINCE_SQL, type Stage } from './state.ts';

type Q = Pick<Tx, 'query'>;

export async function orderDetail(ctx: Ctx, db: Q, id: string) {
  const o = (await db.query<Record<string, unknown> & { id: string; customer_phone: string; replaces_order_id: string | null; replaced_by_order_id: string | null }>(
    `SELECT o.*, ${STAGE_SQL} AS stage,
      (SELECT display_id FROM orders r WHERE r.id = o.replaces_order_id) AS replaces_display_id,
      (SELECT display_id FROM orders r WHERE r.id = o.replaced_by_order_id) AS replaced_by_display_id
     FROM orders o WHERE o.id = $1 AND o.deleted_at IS NULL`, [id])).rows[0];
  if (!o) throw notFound('No such order');
  const [items, parcels, txns, returns, flags, events, conv] = await Promise.all([
    db.query(`SELECT i.*, v.stock_on_hand, v.stock_reserved FROM order_items i LEFT JOIN variants v ON v.id = i.variant_id WHERE i.order_id = $1 ORDER BY i.position`, [id]),
    db.query(`SELECT f.*, COALESCE((SELECT json_agg(json_build_object('order_item_id', fi.order_item_id, 'quantity', fi.quantity)) FROM fulfillment_items fi WHERE fi.fulfillment_id = f.id), '[]') AS items
      FROM fulfillments f WHERE f.order_id = $1 ORDER BY f.created_at`, [id]),
    db.query('SELECT * FROM order_transactions WHERE order_id = $1 ORDER BY at', [id]),
    db.query('SELECT * FROM order_returns WHERE order_id = $1 ORDER BY created_at', [id]),
    db.query('SELECT * FROM order_flags WHERE order_id = $1 ORDER BY status, created_at DESC', [id]),
    db.query('SELECT id, kind, data, actor_id, actor_name, at FROM order_events WHERE order_id = $1 ORDER BY at, id', [id]),
    o.conversation_id ? db.query('SELECT id, channel, name, stage FROM conversations WHERE id = $1', [o.conversation_id]) : Promise.resolve({ rows: [] }),
  ]);
  const { state } = await loadState(db, id, false);
  const econ = (await economicsFor(ctx, db, [id])).get(id) ?? null;
  return {
    order: {
      ...o, items: items.rows, parcels: (parcels.rows as { id: string; status: string }[]).map((p) => ({
        ...p, actions: allowedParcelActions(state, state.parcels.find((x) => x.id === p.id)!),
      })),
      transactions: txns.rows, returns: returns.rows, flags: flags.rows, events: events.rows, conversation: conv.rows[0] ?? null,
    },
    actions: allowedActions(state),
    money: { outstanding: outstanding(state), refundable: refundable(state) },
    economics: econ,
    delivery_record: await deliveryRecord(db, o.customer_phone),
  };
}

export type ListFilter = {
  q?: string; status?: string[]; stage?: Stage; payment_status?: string[]; fulfillment_status?: string[]; source?: string[]; order_type?: string;
  from?: string; to?: string; customer_id?: string; flagged?: boolean; on_hold?: boolean; courier?: string;
  // carry: also orders placed before `from` that are still in progress (so a month view doesn't hide open work).
  carry?: boolean;
  sort: 'newest' | 'oldest' | 'waiting'; limit: number; offset: number;
};
export type CountFilter = Partial<Omit<ListFilter, 'stage' | 'sort' | 'limit' | 'offset'>>;

// The card / row every list shows: who, what, how much, where it waits and since when, open flags, the parcel.
const CARD = `o.id, o.display_id, o.status, o.payment_status, o.fulfillment_status, o.return_status, o.order_type, o.production_status, o.source,
  o.created_via, o.customer_id, o.customer_name, o.customer_phone, o.shipping_address, o.shipping_area, o.shipping_district, o.customer_note,
  o.payment_method, o.subtotal, o.shipping_total, o.discount_total, o.total, o.paid_total, o.refunded_total, o.on_hold, o.hold_reason,
  o.placed_at, o.confirmed_at, o.completed_at, o.cancelled_at, o.settled_at, o.conversation_id, o.created_at, o.customer_alt_phone, o.tracking_sent_at,
  -- Who took it: the staff member's name (customers and the AI take theirs themselves; created_via says which).
  (SELECT s.name FROM staff_users s WHERE s.id = o.created_by) AS created_by_name,
  GREATEST(0, o.total - (o.paid_total - o.refunded_total)) AS outstanding,
  ${STAGE_SQL} AS stage, ${WAITING_SINCE_SQL} AS waiting_since, ${UNALLOCATED_SQL} AS unallocated, ${STOCK_IN_SQL} AS stock_in,
  COALESCE((SELECT json_agg(json_build_object('id', i.id, 'title', i.title, 'variant_title', i.variant_title, 'sku', i.sku, 'thumbnail', i.thumbnail,
    'quantity', i.quantity, 'unit_price', i.unit_price, 'remaining', i.quantity - i.fulfilled_quantity, 'variant_id', i.variant_id, 'allocated', i.allocated) ORDER BY i.position)
    FROM order_items i WHERE i.order_id = o.id), '[]') AS items,
  COALESCE((SELECT json_agg(json_build_object('id', f.id, 'status', f.status, 'courier', f.courier, 'consignment_id', f.consignment_id,
    'tracking_code', f.tracking_code, 'tracking_url', f.tracking_url, 'courier_status', f.courier_status, 'issue', f.issue, 'cod_amount', f.cod_amount,
    'courier_fee', f.courier_fee, 'fee_confirmed', f.fee_confirmed) ORDER BY f.created_at)
    FROM fulfillments f WHERE f.order_id = o.id AND f.status <> 'cancelled'), '[]') AS parcels,
  COALESCE((SELECT json_agg(json_build_object('id', fl.id, 'type', fl.type, 'note', fl.note, 'follow_up_on', fl.follow_up_on))
    FROM order_flags fl WHERE fl.order_id = o.id AND fl.status = 'open'), '[]') AS open_flags`;

// The WHERE every order list and count shares: search, filters and the period (by when the order was placed).
function orderWhere(f: CountFilter & { stage?: Stage }, opts: { period?: 'in' | 'before' } = {}) {
  const where = ['o.deleted_at IS NULL'];
  const vals: unknown[] = [];
  const p = (v: unknown) => { vals.push(v); return `$${vals.length}`; };
  if (f.q) {
    const q = f.q.trim().replace(/^#/, '');
    const phone = normalizePhone(q);
    where.push(`(${/^\d{1,9}$/.test(q) ? `o.display_id = ${p(Number(q))} OR ` : ''}o.customer_name ILIKE ${p(`%${q.replace(/[%_]/g, '')}%`)}
      OR o.customer_phone = ${p(phone ?? q)} OR EXISTS (SELECT 1 FROM fulfillments f WHERE f.order_id = o.id AND (f.consignment_id = ${p(q)} OR f.tracking_code = ${p(q)})))`);
  }
  if (f.status?.length) where.push(`o.status = ANY(${p(f.status)})`);
  else where.push(`o.status <> 'draft'`);
  if (f.payment_status?.length) where.push(`o.payment_status = ANY(${p(f.payment_status)})`);
  if (f.fulfillment_status?.length) where.push(`o.fulfillment_status = ANY(${p(f.fulfillment_status)})`);
  if (f.source?.length) where.push(`o.source = ANY(${p(f.source)})`);
  if (f.order_type) where.push(`o.order_type = ${p(f.order_type)}`);
  if (f.customer_id) where.push(`o.customer_id = ${p(f.customer_id)}`);
  if (f.flagged) where.push(`EXISTS (SELECT 1 FROM order_flags fl WHERE fl.order_id = o.id AND fl.status = 'open')`);
  if (f.on_hold !== undefined) where.push(f.on_hold ? 'o.on_hold' : 'NOT o.on_hold');
  if (f.courier) where.push(`EXISTS (SELECT 1 FROM fulfillments fc WHERE fc.order_id = o.id AND fc.courier = ${p(f.courier)} AND fc.status <> 'cancelled')`);
  if (f.stage) where.push(`(${STAGE_SQL}) = ${p(f.stage)}`);
  const from = f.from ? shopDayStart(f.from) : null;
  const to = f.to ? new Date(shopDayStart(f.to).getTime() + 86400_000) : null;
  const active = () => `(${STAGE_SQL}) = ANY(${p(ACTIVE_STAGES)})`;
  if (opts.period === 'before') {
    // Only orders from before the period that are still in progress.
    if (!from) where.push('false');
    else where.push(`o.placed_at < ${p(from)}`, active());
  } else {
    const inPeriod = [from && `o.placed_at >= ${p(from)}`, to && `o.placed_at < ${p(to)}`].filter(Boolean).join(' AND ');
    if (inPeriod) where.push(f.carry && from ? `((${inPeriod}) OR (o.placed_at < ${p(from)} AND ${active()}))` : inPeriod);
  }
  return { w: `WHERE ${where.join(' AND ')}`, vals };
}

export async function listOrders(db: Q, f: ListFilter) {
  const { w, vals } = orderWhere(f);
  const order = f.sort === 'oldest' ? 'o.placed_at ASC' : f.sort === 'waiting' ? 'waiting_since ASC NULLS LAST' : 'o.placed_at DESC NULLS LAST, o.created_at DESC';
  const count = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM orders o ${w}`, vals)).rows[0].n;
  const rows = (await db.query(`SELECT * FROM (SELECT ${CARD} FROM orders o ${w}) o ORDER BY ${order} LIMIT ${f.limit} OFFSET ${f.offset}`, vals)).rows;
  return { orders: rows, count };
}

// Each stage's count and how long its oldest order has waited, for the same search, filters and period as the
// list; plus the period's total, the settled orders' money, and open orders from before the period.
export async function stageCounts(db: Q, f: CountFilter = {}, now = new Date()) {
  const { w, vals } = orderWhere(f);
  const rows = (await db.query<{ stage: Stage; n: number; oldest: Date | null; held: number }>(
    `SELECT stage, count(*)::int AS n, min(waiting_since) AS oldest, count(*) FILTER (WHERE on_hold)::int AS held FROM (
       SELECT ${STAGE_SQL} AS stage, ${WAITING_SINCE_SQL} AS waiting_since, o.on_hold FROM orders o ${w}
     ) x GROUP BY stage`, vals)).rows;
  // Settled: what came in (net of refunds) and what the couriers charged.
  const settled = (await db.query<{ revenue: number; courier_charges: number }>(
    `SELECT COALESCE(sum(o.paid_total - o.refunded_total), 0)::float AS revenue,
       COALESCE(sum((SELECT COALESCE(sum(f.courier_fee), 0) FROM fulfillments f WHERE f.order_id = o.id AND f.status <> 'cancelled')), 0)::float AS courier_charges
     FROM orders o ${w} AND (${STAGE_SQL}) = 'settled'`, vals)).rows[0];
  const before = orderWhere(f, { period: 'before' });
  const earlierOpen = f.from && !f.carry ? (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM orders o ${before.w}`, before.vals)).rows[0].n : 0;
  const flags = (await db.query<{ open: number; due: number; drafts: number; unallocated: number; unallocated_stock_in: number }>(
    `SELECT (SELECT count(DISTINCT fl.order_id)::int FROM order_flags fl JOIN orders o ON o.id = fl.order_id WHERE fl.status = 'open' AND o.deleted_at IS NULL) AS open,
       (SELECT count(*)::int FROM order_flags fl JOIN orders o ON o.id = fl.order_id WHERE fl.status = 'open' AND fl.follow_up_on <= $1::date AND o.deleted_at IS NULL) AS due,
       (SELECT count(*)::int FROM orders o WHERE o.status = 'draft' AND o.deleted_at IS NULL AND o.created_via = 'ai') AS drafts,
       (SELECT count(*)::int FROM orders o WHERE o.status IN ('pending', 'confirmed') AND o.deleted_at IS NULL AND ${UNALLOCATED_SQL} > 0) AS unallocated,
       (SELECT count(*)::int FROM orders o WHERE o.status IN ('pending', 'confirmed') AND o.deleted_at IS NULL AND ${UNALLOCATED_SQL} > 0 AND ${STOCK_IN_SQL}) AS unallocated_stock_in`, [shopDay(now)])).rows[0];
  return {
    stages: Object.fromEntries(STAGES.map((s) => {
      const r = rows.find((x) => x.stage === s);
      return [s, { count: r?.n ?? 0, on_hold: r?.held ?? 0, oldest_waiting_minutes: r?.oldest ? Math.max(0, Math.floor((now.getTime() - new Date(r.oldest).getTime()) / 60_000)) : null }];
    })),
    total: rows.reduce((n, r) => n + r.n, 0),
    settled: { orders: rows.find((x) => x.stage === 'settled')?.n ?? 0, revenue: settled.revenue, courier_charges: settled.courier_charges },
    earlier_open: earlierOpen,
    flags_open: flags.open, follow_ups_due: flags.due, ai_drafts: flags.drafts,
    unallocated: flags.unallocated, unallocated_stock_in: flags.unallocated_stock_in,
  };
}

// What to take off the shelf for a set of orders (the packing table's list), by variant.
export async function pickList(db: Q, orderIds: string[]) {
  return (await db.query(`SELECT i.variant_id, i.sku, i.title, i.variant_title, max(i.thumbnail) AS thumbnail, sum(i.quantity - i.fulfilled_quantity)::int AS quantity,
      array_agg(DISTINCT o.display_id) AS orders
    FROM order_items i JOIN orders o ON o.id = i.order_id
    WHERE o.id = ANY($1) AND i.quantity > i.fulfilled_quantity GROUP BY i.variant_id, i.sku, i.title, i.variant_title ORDER BY i.title, i.variant_title`, [orderIds])).rows;
}
