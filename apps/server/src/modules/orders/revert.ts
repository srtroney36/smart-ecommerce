// Revert: an order's latest step undone, as if it never happened, then the one before, and so on back to how it
// was placed. Works the same for every step (confirmed, packed, booked, dispatched, delivered, settled, cancelled,
// received back, a return, an exchange, money given back, a flag...): the order as it stood before the step is put
// back (steps.ts kept it), the stock movements the step made are removed (so stock and its costing read as if it
// never happened), held stock follows, and a replacement order the step made is deleted.
//
// Refused when undoing would be wrong: money that came in online, a replacement that has moved on, units put back on
// the shelf that have gone since, or a payment recorded after the step outside of any step.
import type { Ctx } from '../../context.ts';
import type { Tx } from '../../db/pool.ts';
import type { Actor } from '../../http.ts';
import { AppError, conflict, forbidden, notFound } from '../../lib/errors.ts';
import { addEvent, deleteOrder, refresh, type Emit } from './service.ts';
import { STAGE_SQL } from './state.ts';
import { noStep } from './steps.ts';

type Row = Record<string, unknown> & { id: string };
type Hold = { order_item_id: string; variant_id: string; quantity: number };
type Snapshot = { order: Row; items: Row[]; parcels: Row[]; parcel_items: Row[]; txns: Row[]; returns: Row[]; flags: Row[]; holds: Hold[];
  customer: { id: string; is_blocked: boolean; blocked_reason: string | null } | null };
export type StepEvent = { kind: string; data: Record<string, unknown>; actor_name: string | null };
export type Reverted = {
  step: { id: number; at: string; by: string | null }; events: StepEvent[];
  stock: { variant_id: string; title: string; on_hand: number; held: number }[];
  booking_left: { courier: string; consignment_id: string }[]; replacement_deleted: number[];
};

// The step Revert undoes now: the latest one not yet reverted, with what it did (its events).
export async function lastStep(tx: Pick<Tx, 'query'>, id: string) {
  const s = (await tx.query<{ id: number; tx_id: number; at: string; before: Snapshot }>(
    'SELECT id, tx_id, at, before FROM order_steps WHERE order_id = $1 AND reverted_at IS NULL ORDER BY id DESC LIMIT 1', [id])).rows[0];
  if (!s) return null;
  const events = (await tx.query<StepEvent>(
    'SELECT kind, data, actor_name FROM order_events WHERE order_id = $1 AND tx_id = $2 ORDER BY id', [id, s.tx_id])).rows;
  return { ...s, events };
}

// Put rows back as they were: every row of the order in the table goes, the kept ones come back.
async function putBack(tx: Tx, table: string, rows: unknown[]) {
  if (rows.length) await tx.query(`INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb)`, [JSON.stringify(rows)]);
}

export async function revertLast(tx: Tx, id: string, actor: Actor, emit: Emit, opts: { step?: number; canRefund?: boolean } = {}): Promise<Reverted> {
  noStep(tx, id); // undoing isn't a step itself (else the next Revert would redo it)
  const o = (await tx.query<{ status: string; promotion_id: string | null }>('SELECT status, promotion_id FROM orders WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id])).rows[0];
  if (!o) throw notFound('No such order');
  const step = await lastStep(tx, id);
  if (!step) throw conflict('nothing_to_revert', 'Nothing to revert: no step of this order has been recorded since it was placed');
  if (opts.step !== undefined && opts.step !== step.id) throw conflict('changed', 'The order changed since you looked: look again before reverting');
  const before = step.before;
  const kinds = step.events.map((e) => e.kind);

  if (step.events.some((e) => e.kind === 'payment' && e.data.online)) throw conflict('paid_online', 'Money was paid online in this step: that can\'t be reverted');
  if (kinds.includes('refund') && opts.canRefund === false) throw forbidden('This step recorded a refund: reverting it needs the refund permission');
  const later = (await tx.query<{ amount: number }>(
    'SELECT amount::float AS amount FROM order_transactions WHERE order_id = $1 AND at > (SELECT at FROM order_steps WHERE id = $2) LIMIT 1', [id, step.id])).rows[0];
  if (later) throw conflict('later_payment', `৳${later.amount} was recorded on this order after this step: remove it first`);

  // A replacement order this step made goes with it, as long as nothing has happened to it since.
  const repl = (await tx.query<{ id: string; display_id: number; moved: boolean }>(
    `SELECT r.id, r.display_id, (EXISTS (SELECT 1 FROM order_steps s WHERE s.order_id = r.id AND s.reverted_at IS NULL)
       OR EXISTS (SELECT 1 FROM fulfillments f WHERE f.order_id = r.id AND f.status <> 'cancelled')
       OR EXISTS (SELECT 1 FROM order_transactions t WHERE t.order_id = r.id)) AS moved
     FROM orders r WHERE r.replaces_order_id = $1 AND r.deleted_at IS NULL AND r.created_at = (SELECT at FROM order_steps WHERE id = $2)`, [id, step.id])).rows;
  const moved = repl.find((r) => r.moved);
  if (moved) throw conflict('replacement_moved', `Replacement order #${moved.display_id} has moved on since: revert or cancel it first`);

  // The stock movements this step made for the order: removed, so the shelf (and its costing) is as before.
  const cur = (await tx.query<{ items: string[]; parcels: string[]; returns: string[] }>(
    `SELECT ARRAY(SELECT id FROM order_items WHERE order_id = $1) AS items, ARRAY(SELECT id FROM fulfillments WHERE order_id = $1) AS parcels,
       ARRAY(SELECT id FROM order_returns WHERE order_id = $1) AS returns`, [id])).rows[0];
  const ids = (now: string[], then: Row[]) => [...new Set([...now, ...then.map((r) => r.id)])];
  const moves = (await tx.query<{ variant_id: string; delta: number; title: string; on_hand: number }>(
    `SELECT m.variant_id, sum(m.delta)::int AS delta, max(v.stock_on_hand)::int AS on_hand,
       max(p.title || CASE WHEN v.title = 'Default' THEN '' ELSE ' · ' || v.title END) AS title
     FROM stock_movements m JOIN variants v ON v.id = m.variant_id JOIN products p ON p.id = v.product_id
     WHERE m.tx_id = $1 AND ((m.ref_type = 'order_item' AND m.ref_id = ANY($2)) OR (m.ref_type = 'fulfillment' AND m.ref_id = ANY($3)) OR (m.ref_type = 'return' AND m.ref_id = ANY($4)))
     GROUP BY m.variant_id`, [step.tx_id, ids(cur.items, before.items), ids(cur.parcels, before.parcels), ids(cur.returns, before.returns)])).rows;
  const gone = moves.find((m) => m.delta > 0 && m.on_hand - m.delta < 0);
  if (gone) throw conflict('stock_gone', `${gone.delta} × ${gone.title} this step put on the shelf ${gone.delta > 1 ? 'have' : 'has'} gone since: it can't be reverted`);
  await tx.query(`WITH d AS (DELETE FROM stock_movements m WHERE m.tx_id = $1 AND ((m.ref_type = 'order_item' AND m.ref_id = ANY($2)) OR (m.ref_type = 'fulfillment' AND m.ref_id = ANY($3))
      OR (m.ref_type = 'return' AND m.ref_id = ANY($4))) RETURNING m.variant_id, m.delta)
    UPDATE variants v SET stock_on_hand = v.stock_on_hand - s.delta, updated_at = now() FROM (SELECT variant_id, sum(delta) AS delta FROM d GROUP BY variant_id) s WHERE v.id = s.variant_id`,
  [step.tx_id, ids(cur.items, before.items), ids(cur.parcels, before.parcels), ids(cur.returns, before.returns)]);

  for (const r of repl) await deleteOrder(tx, r.id, actor);

  // Held stock: what the order holds now gives way to what it held then.
  const heldNow = (await tx.query<Hold>('SELECT order_item_id, variant_id, quantity FROM stock_reservations WHERE order_id = $1', [id])).rows;
  const held = new Map<string, number>();
  for (const h of heldNow) held.set(h.variant_id, (held.get(h.variant_id) ?? 0) - h.quantity);
  for (const h of before.holds) held.set(h.variant_id, (held.get(h.variant_id) ?? 0) + h.quantity);
  for (const [v, d] of held) if (d) await tx.query('UPDATE variants SET stock_reserved = GREATEST(0, stock_reserved + $2) WHERE id = $1', [v, d]);

  // The order's own rows, as they were.
  await tx.query('DELETE FROM stock_reservations WHERE order_id = $1', [id]);
  await tx.query('DELETE FROM fulfillments WHERE order_id = $1', [id]); // its parcel lines go with it
  await tx.query('DELETE FROM order_items WHERE order_id = $1', [id]);
  for (const t of ['order_transactions', 'order_returns', 'order_flags']) await tx.query(`DELETE FROM ${t} WHERE order_id = $1`, [id]);
  // Messages that really went out stay said (the tracking link, the invoice).
  const sent = (await tx.query<{ tracking_sent_at: string | null; invoice_sent_at: string | null }>('SELECT tracking_sent_at, invoice_sent_at FROM orders WHERE id = $1', [id])).rows[0];
  const cols = (await tx.query<{ c: string }>(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'orders' AND column_name <> 'id' ORDER BY ordinal_position`)).rows.map((r) => `"${r.c}"`);
  await tx.query(`UPDATE orders SET (${cols.join(', ')}) = (SELECT ${cols.join(', ')} FROM jsonb_populate_record(NULL::orders, $2::jsonb)) WHERE id = $1`, [id, JSON.stringify(before.order)]);
  await tx.query('UPDATE orders SET tracking_sent_at = $2, invoice_sent_at = $3 WHERE id = $1', [id, sent.tracking_sent_at, sent.invoice_sent_at]);
  await putBack(tx, 'order_items', before.items);
  await putBack(tx, 'fulfillments', before.parcels);
  await putBack(tx, 'fulfillment_items', before.parcel_items);
  await putBack(tx, 'order_transactions', before.txns);
  await putBack(tx, 'order_returns', before.returns);
  await putBack(tx, 'order_flags', before.flags);
  await putBack(tx, 'stock_reservations', before.holds);
  // Outside the order: a number the step blocked, and the promotion its placing used.
  if (before.customer && step.events.some((e) => e.kind === 'sent_back' && e.data.blocked)) {
    await tx.query('UPDATE customers SET is_blocked = $2, blocked_reason = $3, updated_at = now() WHERE id = $1', [before.customer.id, before.customer.is_blocked, before.customer.blocked_reason]);
  }
  if (before.order.status === 'draft' && o.status !== 'draft' && o.promotion_id) {
    await tx.query('UPDATE promotions SET used_count = GREATEST(0, used_count - 1) WHERE id = $1', [o.promotion_id]);
  }

  // A booking the step made stays with the courier: said, so it's cancelled there too.
  const booking_left = step.events.filter((e) => e.kind === 'courier_booked' && e.data.consignment_id)
    .map((e) => ({ courier: String(e.data.courier), consignment_id: String(e.data.consignment_id) }));
  await tx.query('UPDATE order_steps SET reverted_at = now(), reverted_by = $2 WHERE id = $1', [step.id, actor.name]);
  await tx.query('UPDATE order_events SET reverted_at = now() WHERE order_id = $1 AND tx_id = $2', [id, step.tx_id]);
  const stock = [...new Set([...moves.map((m) => m.variant_id), ...[...held].filter(([, d]) => d).map(([v]) => v)])].map((v) => ({
    variant_id: v, title: moves.find((m) => m.variant_id === v)?.title ?? '', on_hand: -(moves.find((m) => m.variant_id === v)?.delta ?? 0), held: held.get(v) ?? 0,
  }));
  const out: Reverted = { step: { id: step.id, at: step.at, by: step.events[0]?.actor_name ?? null }, events: step.events, stock, booking_left, replacement_deleted: repl.map((r) => r.display_id) };
  await addEvent(tx, id, 'reverted', { step: step.id, undid: [...new Set(kinds)], step_at: step.at, step_by: out.step.by,
    ...(booking_left.length ? { booking_left } : {}), ...(repl.length ? { replacement_deleted: out.replacement_deleted } : {}) }, actor);
  await tx.query('UPDATE orders SET updated_at = now() WHERE id = $1', [id]);
  await refresh(tx, id, emit, actor);
  return out;
}

// What Revert would do now, worked out by doing it and rolling back: the stage it goes back to, the money and stock
// that change, what can't be undone from here. `blocked` says why it can't be reverted.
export type RevertPreview = { step: Reverted['step'] | null; events: StepEvent[]; from: string; to: string | null;
  total: [number, number]; paid: [number, number]; stock: Reverted['stock']; booking_left: Reverted['booking_left']; replacement_deleted: number[]; blocked: string | null };

class Rollback extends Error {
  value: RevertPreview;
  constructor(value: RevertPreview) { super('preview'); this.value = value; }
}

export async function revertPreview(ctx: Ctx, id: string, canRefund: boolean): Promise<RevertPreview> {
  const look = async (tx: Pick<Tx, 'query'>) => (await tx.query<{ stage: string; total: number; paid: number }>(
    `SELECT ${STAGE_SQL} AS stage, o.total::float AS total, (o.paid_total - o.refunded_total)::float AS paid FROM orders o WHERE o.id = $1 AND o.deleted_at IS NULL`, [id])).rows[0];
  try {
    await ctx.db.tx(async (tx) => {
      const a = await look(tx);
      if (!a) throw notFound('No such order');
      const step = await lastStep(tx, id);
      const base = { step: step ? { id: step.id, at: step.at, by: step.events[0]?.actor_name ?? null } : null, events: step?.events ?? [], from: a.stage,
        total: [a.total, a.total] as [number, number], paid: [a.paid, a.paid] as [number, number], stock: [], booking_left: [], replacement_deleted: [] };
      let r: Reverted;
      try {
        r = await revertLast(tx, id, { id: null, name: 'preview' }, () => {}, { canRefund });
      } catch (e) {
        if (!(e instanceof AppError) || e.status >= 500) throw e;
        throw new Rollback({ ...base, to: null, blocked: e.message });
      }
      const b = await look(tx);
      throw new Rollback({ ...base, step: r.step, to: b.stage, total: [a.total, b.total], paid: [a.paid, b.paid], stock: r.stock, booking_left: r.booking_left,
        replacement_deleted: r.replacement_deleted, blocked: null });
    });
  } catch (e) {
    if (e instanceof Rollback) return e.value;
    throw e;
  }
  throw new Error('unreachable');
}
