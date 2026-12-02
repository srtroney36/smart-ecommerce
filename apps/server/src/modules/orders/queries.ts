// Reading orders: the detail page, the list, and the processing queue (stage counts, cards, pick list).
import type { Ctx } from '../../context.ts';
import type { Tx } from '../../db/pool.ts';
import { notFound } from '../../lib/errors.ts';
import { normalizePhone } from '../../lib/phone.ts';
import { shopDay, shopDayStart } from '../../lib/time.ts';
import { deliveryRecord } from '../customers/service.ts';
import { economicsFor } from './economics.ts';
import { journeys } from './journey.ts';
import { loadState } from './service.ts';
import { ACTIVE_STAGES, FLAGGED_SQL, allowedActions, allowedParcelActions, guard, outstanding, refundable, STAGE_SQL, STAGES, STOCK_IN_SQL, UNALLOCATED_SQL, WAITING_SINCE_SQL, type Stage } from './state.ts';

type Q = Pick<Tx, 'query'>;

// "Issue solved": the order was flagged and the flag was resolved, nothing is flagged now, and nothing from it is still
// under way (goods coming back, or the replacement it was exchanged for still on its way).
const LAST_RESOLVED = `(SELECT json_build_object('type', fl.type, 'note', fl.resolution_note, 'at', fl.resolved_at, 'by', s.name)
  FROM order_flags fl LEFT JOIN staff_users s ON s.id = fl.resolved_by WHERE fl.order_id = o.id AND fl.status = 'resolved' ORDER BY fl.resolved_at DESC NULLS LAST LIMIT 1)`;
// Something to revert: a step of the order not yet reverted (revert.ts).
const CAN_REVERT = `EXISTS (SELECT 1 FROM order_steps s WHERE s.order_id = o.id AND s.reverted_at IS NULL)`;
const REPLACEMENT_OUT = `EXISTS (SELECT 1 FROM orders ro WHERE ro.id = o.replaced_by_order_id AND ro.deleted_at IS NULL
  AND (SELECT ${STAGE_SQL} FROM orders o WHERE o.id = ro.id) NOT IN ('delivered', 'settled', 'closed'))`;
type Solved = { type: string; note: string | null; at: string; by: string | null };
const issueSolved = (r: { last_resolved?: Solved | null; open_flags: number; stage: string; replacement_out?: boolean }) =>
  r.last_resolved && !r.open_flags && r.stage !== 'returning' && !r.replacement_out ? r.last_resolved : null;

export async function orderDetail(ctx: Ctx, db: Q, id: string) {
  const o = (await db.query<Record<string, unknown> & { id: string; customer_phone: string; replaces_order_id: string | null; replaced_by_order_id: string | null;
    stage: string; last_resolved: Solved | null; replacement_out: boolean }>(
    `SELECT o.*, ${STAGE_SQL} AS stage, ${LAST_RESOLVED} AS last_resolved, ${REPLACEMENT_OUT} AS replacement_out, ${CAN_REVERT} AS can_revert,
      (SELECT display_id FROM orders r WHERE r.id = o.replaces_order_id) AS replaces_display_id,
      (SELECT display_id FROM orders r WHERE r.id = o.replaced_by_order_id) AS replaced_by_display_id
     FROM orders o WHERE o.id = $1 AND o.deleted_at IS NULL`, [id])).rows[0];
  if (!o) throw notFound('No such order');
  const [items, parcels, txns, returns, flags, events, conv] = await Promise.all([
    db.query(`SELECT i.*, v.stock_on_hand, v.stock_reserved FROM order_items i LEFT JOIN variants v ON v.id = i.variant_id WHERE i.order_id = $1 ORDER BY i.position`, [id]),
    db.query(`SELECT f.*, COALESCE((SELECT json_agg(json_build_object('order_item_id', fi.order_item_id, 'quantity', fi.quantity)) FROM fulfillment_items fi WHERE fi.fulfillment_id = f.id), '[]') AS items
      FROM fulfillments f WHERE f.order_id = $1 ORDER BY f.created_at`, [id]),
    db.query('SELECT * FROM order_transactions WHERE order_id = $1 ORDER BY at', [id]),
    db.query(`SELECT r.*, ro.display_id AS replacement_display_id, (SELECT ${STAGE_SQL} FROM orders o WHERE o.id = r.replacement_order_id) AS replacement_stage
      FROM order_returns r LEFT JOIN orders ro ON ro.id = r.replacement_order_id WHERE r.order_id = $1 ORDER BY r.created_at`, [id]),
    db.query('SELECT * FROM order_flags WHERE order_id = $1 ORDER BY status, created_at DESC', [id]),
    db.query('SELECT id, kind, data, actor_id, actor_name, at, reverted_at FROM order_events WHERE order_id = $1 ORDER BY at, id', [id]),
    o.conversation_id ? db.query('SELECT id, channel, name, stage FROM conversations WHERE id = $1', [o.conversation_id]) : Promise.resolve({ rows: [] }),
  ]);
  const { state } = await loadState(db, id, false);
  const openReturn = (returns.rows as { status: string }[]).some((r) => r.status === 'requested');
  const econ = (await economicsFor(ctx, db, [id])).get(id) ?? null;
  return {
    order: {
      ...o, items: items.rows, parcels: (parcels.rows as { id: string; status: string }[]).map((p) => ({
        ...p, actions: allowedParcelActions(state, state.parcels.find((x) => x.id === p.id)!),
      })),
      transactions: txns.rows, returns: returns.rows, flags: flags.rows, events: events.rows, conversation: conv.rows[0] ?? null,
      issue_solved: issueSolved({ ...o, open_flags: (flags.rows as { status: string }[]).filter((f) => f.status === 'open').length }),
      journey: (await journeys(db, [id])).get(id),
    },
    actions: allowedActions(state),
    // What the Edit order window can't change right now, and why (null: open).
    // correction: delivered, so changing the items corrects the record (the stock follows what was really sent).
    edit_locks: {
      items: !guard(state, 'edit_items') ? null : (openReturn ? 'A return is open on this order: finish it first' : guard(state, 'correct_items')?.message ?? null),
      correction: !!guard(state, 'edit_items') && !guard(state, 'correct_items') && !openReturn,
      details: guard(state, 'edit_contact')?.message ?? null,
    },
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
  issue?: Issue;
  sort: 'newest' | 'oldest' | 'waiting'; limit: number; offset: number;
};
export type CountFilter = Partial<Omit<ListFilter, 'stage' | 'sort' | 'limit' | 'offset' | 'issue'>>;

// The Issues view: what needs action (whatever its date), and the log of how problems ended, each dated by when it
// happened (resolved, cancelled, sent back or returned, exchanged), not when the order was placed.
export const ISSUES = ['open', 'coming_back', 'cases', 'resolved', 'cancelled', 'returns', 'exchanges'] as const;
export type Issue = (typeof ISSUES)[number];
const REPLACEMENT_LIVE = `(o.replaces_order_id IS NOT NULL AND (${STAGE_SQL}) NOT IN ('delivered', 'settled', 'closed'))`;
// A case: an order whose goods came back, are coming back, or were exchanged or resent (a replacement order belongs to
// its original's case). Open while anything is still on the way, back or out.
const CASE_OPEN = `(EXISTS (SELECT 1 FROM order_returns r WHERE r.order_id = o.id AND r.status = 'requested')
  OR EXISTS (SELECT 1 FROM fulfillments f WHERE f.order_id = o.id AND f.status = 'returning')
  OR EXISTS (SELECT 1 FROM orders ro WHERE ro.replaces_order_id = o.id AND ro.deleted_at IS NULL AND ro.status <> 'cancelled'
    AND (SELECT ${STAGE_SQL} FROM orders o WHERE o.id = ro.id) NOT IN ('delivered', 'settled', 'closed')))`;
const ISSUE: Record<Issue, { where: string; at: string; events: string[] }> = {
  // Flagged (open flags, on any non-cancelled order), coming back, or a replacement still on its way. Waiting since the
  // flag was raised, else since it entered its stage.
  open: { where: `((o.status <> 'cancelled' AND ${FLAGGED_SQL}) OR (${STAGE_SQL}) = 'returning' OR ${REPLACEMENT_LIVE})`,
    at: `COALESCE((SELECT min(fl.created_at) FROM order_flags fl WHERE fl.order_id = o.id AND fl.status = 'open'), ${WAITING_SINCE_SQL})`,
    events: ['flag_added', 'sent_back', 'return_requested', 'returning', 'exchanged'] },
  // Cases: each order's products followed through returns, exchanges and resends (open ones first).
  cases: { where: `(EXISTS (SELECT 1 FROM order_returns r WHERE r.order_id = o.id)
      OR EXISTS (SELECT 1 FROM fulfillments f WHERE f.order_id = o.id AND f.status IN ('returning', 'returned'))
      OR (o.replaces_order_id IS NULL AND EXISTS (SELECT 1 FROM orders ro WHERE ro.replaces_order_id = o.id AND ro.deleted_at IS NULL)))`,
    at: `GREATEST((SELECT max(COALESCE(r.received_at, r.created_at)) FROM order_returns r WHERE r.order_id = o.id),
      (SELECT max(ro.created_at) FROM orders ro WHERE ro.replaces_order_id = o.id), (SELECT max(COALESCE(f.returned_at, f.returning_at)) FROM fulfillments f WHERE f.order_id = o.id))`,
    events: ['return_requested', 'return_received', 'exchanged', 'sent_back', 'returning'] },
  // On its way back to us (a parcel not delivered, or goods a customer is returning): to receive when it arrives.
  coming_back: { where: `(EXISTS (SELECT 1 FROM fulfillments f WHERE f.order_id = o.id AND f.status = 'returning') OR EXISTS (SELECT 1 FROM order_returns r WHERE r.order_id = o.id AND r.status = 'requested'))`,
    at: WAITING_SINCE_SQL, events: ['sent_back', 'returning', 'return_requested'] },
  resolved: { where: `EXISTS (SELECT 1 FROM order_flags fl WHERE fl.order_id = o.id AND fl.status = 'resolved')`,
    at: `(SELECT max(fl.resolved_at) FROM order_flags fl WHERE fl.order_id = o.id AND fl.status = 'resolved')`, events: ['flag_resolved'] },
  cancelled: { where: `o.status = 'cancelled'`, at: 'o.cancelled_at', events: ['cancelled'] },
  returns: { where: `(EXISTS (SELECT 1 FROM order_returns r WHERE r.order_id = o.id) OR EXISTS (SELECT 1 FROM fulfillments f WHERE f.order_id = o.id AND f.status IN ('returning', 'returned')))`,
    at: `GREATEST((SELECT max(r.created_at) FROM order_returns r WHERE r.order_id = o.id), (SELECT max(f.returning_at) FROM fulfillments f WHERE f.order_id = o.id),
      (SELECT max(e.at) FROM order_events e WHERE e.order_id = o.id AND e.kind IN ('sent_back', 'returning', 'return_requested')), (SELECT max(COALESCE(f.returned_at, f.shipped_at, f.packed_at)) FROM fulfillments f WHERE f.order_id = o.id AND f.status IN ('returning', 'returned')))`,
    events: ['sent_back', 'return_requested', 'return_received', 'returning', 'return_cancelled'] },
  exchanges: { where: 'o.replaced_by_order_id IS NOT NULL', at: '(SELECT ro.created_at FROM orders ro WHERE ro.id = o.replaced_by_order_id)', events: ['exchanged'] },
};
// The latest event that says what happened, for the log line.
const issueEvent = (i: Issue) => `(SELECT json_build_object('kind', e.kind, 'data', e.data, 'actor_name', e.actor_name, 'at', e.at) FROM order_events e
  WHERE e.order_id = o.id AND e.kind IN (${ISSUE[i].events.map((k) => `'${k}'`).join(', ')}) ORDER BY e.at DESC, e.id DESC LIMIT 1)`;

// The card / row every list shows: who, what, how much, where it waits and since when, open flags, the parcel.
const CARD = `o.id, o.display_id, o.status, o.payment_status, o.fulfillment_status, o.return_status, o.order_type, o.production_status, o.source,
  o.created_via, o.customer_id, o.customer_name, o.customer_phone, o.shipping_address, o.shipping_area, o.shipping_district, o.customer_note,
  o.payment_method, o.subtotal, o.shipping_total, o.discount_total, o.total, o.paid_total, o.refunded_total, o.on_hold, o.hold_reason,
  o.placed_at, o.confirmed_at, o.completed_at, o.cancelled_at, o.settled_at, o.conversation_id, o.created_at, o.customer_alt_phone, o.tracking_sent_at, o.invoice_sent_at, o.delivery_timing, o.delivery_date,
  -- Who took it: the staff member's name (customers and the AI take theirs themselves; created_via says which).
  (SELECT s.name FROM staff_users s WHERE s.id = o.created_by) AS created_by_name,
  GREATEST(0, o.total - (o.paid_total - o.refunded_total)) AS outstanding,
  ${STAGE_SQL} AS stage, ${WAITING_SINCE_SQL} AS waiting_since, ${UNALLOCATED_SQL} AS unallocated, ${STOCK_IN_SQL} AS stock_in,
  COALESCE((SELECT json_agg(json_build_object('id', i.id, 'title', i.title, 'variant_title', i.variant_title, 'sku', i.sku, 'thumbnail', i.thumbnail,
    'quantity', i.quantity, 'unit_price', i.unit_price, 'remaining', GREATEST(0, i.quantity - i.dropped_quantity - i.fulfilled_quantity), 'variant_id', i.variant_id, 'allocated', i.allocated) ORDER BY i.position)
    FROM order_items i WHERE i.order_id = o.id), '[]') AS items,
  COALESCE((SELECT json_agg(json_build_object('id', f.id, 'status', f.status, 'courier', f.courier, 'consignment_id', f.consignment_id,
    'tracking_code', f.tracking_code, 'tracking_url', f.tracking_url, 'courier_status', f.courier_status, 'issue', f.issue, 'cod_amount', f.cod_amount,
    'courier_fee', f.courier_fee, 'fee_confirmed', f.fee_confirmed) ORDER BY f.created_at)
    FROM fulfillments f WHERE f.order_id = o.id AND f.status <> 'cancelled'), '[]') AS parcels,
  COALESCE((SELECT json_agg(json_build_object('id', fl.id, 'type', fl.type, 'note', fl.note, 'follow_up_on', fl.follow_up_on))
    FROM order_flags fl WHERE fl.order_id = o.id AND fl.status = 'open'), '[]') AS open_flags,
  -- Goods coming back (a return or an exchange), and the exchange's other side: the replacement (with how far it's got)
  -- or, on a replacement, the order it replaces and whether the old goods are back yet.
  COALESCE((SELECT json_agg(json_build_object('id', r.id, 'kind', r.kind, 'write_off', r.write_off, 'units', (SELECT COALESCE(sum((x->>'quantity')::int), 0) FROM jsonb_array_elements(r.items) x),
    'refund_amount', r.refund_amount, 'replacement_display_id', (SELECT ro.display_id FROM orders ro WHERE ro.id = r.replacement_order_id)) ORDER BY r.created_at)
    FROM order_returns r WHERE r.order_id = o.id AND r.status = 'requested'), '[]') AS open_returns,
  (SELECT ro.display_id FROM orders ro WHERE ro.id = o.replaced_by_order_id) AS replaced_by_display_id,
  (SELECT ro.display_id FROM orders ro WHERE ro.id = o.replaces_order_id) AS replaces_display_id,
  -- On a replacement: the old goods are coming (a return still open), back (received), or kept (the return called off).
  (SELECT CASE WHEN bool_or(r.status = 'requested') THEN 'coming' WHEN bool_or(r.status = 'received') THEN 'back' ELSE 'kept' END
    FROM order_returns r WHERE r.replacement_order_id = o.id) AS old_goods,
  ${LAST_RESOLVED} AS last_resolved, (o.replaced_by_order_id IS NOT NULL AND ${REPLACEMENT_OUT}) AS replacement_out, ${CAN_REVERT} AS can_revert`;

// The WHERE every order list and count shares: search, filters and the period (by when the order was placed).
function orderWhere(f: CountFilter & { stage?: Stage; issue?: Issue }, opts: { period?: 'in' | 'before' } = {}) {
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
  if (f.flagged) where.push(`o.status <> 'cancelled'`, FLAGGED_SQL);
  if (f.on_hold !== undefined) where.push(f.on_hold ? 'o.on_hold' : 'NOT o.on_hold');
  if (f.courier) where.push(`EXISTS (SELECT 1 FROM fulfillments fc WHERE fc.order_id = o.id AND fc.courier = ${p(f.courier)} AND fc.status <> 'cancelled')`);
  // stage=flagged (older links): the flagged orders, whatever stage they're in.
  if (f.stage === 'flagged') where.push(`o.status <> 'cancelled'`, FLAGGED_SQL);
  else if (f.stage) where.push(`(${STAGE_SQL}) = ${p(f.stage)}`);
  if (f.issue) where.push(ISSUE[f.issue].where);
  const from = f.from ? shopDayStart(f.from) : null;
  const to = f.to ? new Date(shopDayStart(f.to).getTime() + 86400_000) : null;
  const active = () => `(${STAGE_SQL}) = ANY(${p(ACTIVE_STAGES)})`;
  if (opts.period === 'before') {
    // Only orders from before the period that are still in progress.
    if (!from) where.push('false');
    else where.push(`o.placed_at < ${p(from)}`, active());
  } else if (f.issue === 'open' || f.issue === 'coming_back') {
    // What needs action shows whatever its date.
  } else if (f.issue === 'cases') {
    // Open cases whatever their date; finished ones in the period.
    const at = ISSUE.cases.at;
    const inPeriod = [from && `${at} >= ${p(from)}`, to && `${at} < ${p(to)}`].filter(Boolean).join(' AND ');
    if (inPeriod) where.push(`(${CASE_OPEN} OR (${inPeriod}))`);
  } else if (f.issue) {
    const at = ISSUE[f.issue].at;
    if (from) where.push(`${at} >= ${p(from)}`);
    if (to) where.push(`${at} < ${p(to)}`);
  } else {
    const inPeriod = [from && `o.placed_at >= ${p(from)}`, to && `o.placed_at < ${p(to)}`].filter(Boolean).join(' AND ');
    if (inPeriod) where.push(f.carry && from ? `((${inPeriod}) OR (o.placed_at < ${p(from)} AND ${active()}))` : inPeriod);
  }
  return { w: `WHERE ${where.join(' AND ')}`, vals };
}

export async function listOrders(db: Q, f: ListFilter) {
  const { w, vals } = orderWhere(f);
  // Issues: what needs action, longest waiting first; the logs, latest first.
  const order = f.issue === 'open' || f.issue === 'coming_back' ? 'issue_at ASC NULLS LAST' : f.issue === 'cases' ? 'case_open DESC, issue_at DESC NULLS LAST' : f.issue ? 'issue_at DESC NULLS LAST'
    : f.sort === 'oldest' ? 'o.placed_at ASC' : f.sort === 'waiting' ? 'waiting_since ASC NULLS LAST' : 'o.placed_at DESC NULLS LAST, o.created_at DESC';
  const extra = f.issue ? `, ${ISSUE[f.issue].at} AS issue_at, ${issueEvent(f.issue)} AS issue_event${f.issue === 'cases' ? `, ${CASE_OPEN} AS case_open` : ''}` : '';
  const count = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM orders o ${w}`, vals)).rows[0].n;
  const rows = (await db.query<Record<string, unknown> & { last_resolved: Solved | null; open_flags: unknown[]; stage: string; replacement_out: boolean }>(
    `SELECT * FROM (SELECT ${CARD}${extra} FROM orders o ${w}) o ORDER BY ${order} LIMIT ${f.limit} OFFSET ${f.offset}`, vals)).rows;
  // Cases: each product's journey too.
  const journey = f.issue === 'cases' ? await journeys(db, rows.map((r) => r.id as string)) : null;
  return { orders: rows.map(({ last_resolved, replacement_out, ...r }) => ({ ...r, issue_solved: issueSolved({ last_resolved, replacement_out, stage: r.stage, open_flags: r.open_flags.length }),
    ...(journey ? { journey: journey.get(r.id as string) } : {}) })), count };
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
    `SELECT (SELECT count(DISTINCT fl.order_id)::int FROM order_flags fl JOIN orders o ON o.id = fl.order_id WHERE fl.status = 'open' AND o.deleted_at IS NULL AND o.status <> 'cancelled') AS open,
       (SELECT count(*)::int FROM order_flags fl JOIN orders o ON o.id = fl.order_id WHERE fl.status = 'open' AND fl.follow_up_on <= $1::date AND o.deleted_at IS NULL AND o.status <> 'cancelled') AS due,
       (SELECT count(*)::int FROM orders o WHERE o.status = 'draft' AND o.deleted_at IS NULL AND o.created_via = 'ai') AS drafts,
       (SELECT count(*)::int FROM orders o WHERE o.status IN ('pending', 'confirmed') AND o.deleted_at IS NULL AND ${UNALLOCATED_SQL} > 0) AS unallocated,
       (SELECT count(*)::int FROM orders o WHERE o.status IN ('pending', 'confirmed') AND o.deleted_at IS NULL AND ${UNALLOCATED_SQL} > 0 AND ${STOCK_IN_SQL}) AS unallocated_stock_in`, [shopDay(now)])).rows[0];
  // The Issues button's badge (needs action) and each log's count for the same search and period.
  const issues: Record<string, number> = {};
  for (const i of ISSUES) {
    const q = orderWhere({ ...f, carry: false, issue: i });
    issues[i] = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM orders o ${q.w}`, q.vals)).rows[0].n;
  }
  return {
    issues,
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
  return (await db.query(`SELECT i.variant_id, i.sku, i.title, i.variant_title, max(i.thumbnail) AS thumbnail, sum(i.quantity - i.dropped_quantity - i.fulfilled_quantity)::int AS quantity,
      array_agg(DISTINCT o.display_id) AS orders
    FROM order_items i JOIN orders o ON o.id = i.order_id
    WHERE o.id = ANY($1) AND i.quantity - i.dropped_quantity > i.fulfilled_quantity GROUP BY i.variant_id, i.sku, i.title, i.variant_title ORDER BY i.title, i.variant_title`, [orderIds])).rows;
}
