// Steps, for Revert: the first time a transaction locks an order to change it (loadState), the order as it stood is
// kept: its row, lines, parcels, money, returns, flags, stock holds (and its customer's block). That's one step;
// everything the transaction then does to the order (its events and stock movements carry the same transaction
// id) is what reverting it undoes. revert.ts puts it back.
import type { Tx } from '../../db/pool.ts';

type Q = Pick<Tx, 'query'>;

// Orders a transaction already took a step for (or must not: one it created, or one it is reverting).
const seen = new WeakMap<object, Set<string>>();
const memo = (tx: object) => { let s = seen.get(tx); if (!s) seen.set(tx, s = new Set()); return s; };

// The order as it stands, as one JSON value.
export const SNAPSHOT_SQL = `jsonb_build_object(
  'order', (SELECT to_jsonb(o) FROM orders o WHERE o.id = $1),
  'items', (SELECT COALESCE(jsonb_agg(to_jsonb(i)), '[]') FROM order_items i WHERE i.order_id = $1),
  'parcels', (SELECT COALESCE(jsonb_agg(to_jsonb(f)), '[]') FROM fulfillments f WHERE f.order_id = $1),
  'parcel_items', (SELECT COALESCE(jsonb_agg(to_jsonb(fi)), '[]') FROM fulfillment_items fi JOIN fulfillments f ON f.id = fi.fulfillment_id WHERE f.order_id = $1),
  'txns', (SELECT COALESCE(jsonb_agg(to_jsonb(t)), '[]') FROM order_transactions t WHERE t.order_id = $1),
  'returns', (SELECT COALESCE(jsonb_agg(to_jsonb(r)), '[]') FROM order_returns r WHERE r.order_id = $1),
  'flags', (SELECT COALESCE(jsonb_agg(to_jsonb(fl)), '[]') FROM order_flags fl WHERE fl.order_id = $1),
  'holds', (SELECT COALESCE(jsonb_agg(to_jsonb(h)), '[]') FROM stock_reservations h WHERE h.order_id = $1),
  'customer', (SELECT jsonb_build_object('id', c.id, 'is_blocked', c.is_blocked, 'blocked_reason', c.blocked_reason)
    FROM customers c JOIN orders o ON o.customer_id = c.id WHERE o.id = $1))`;

// Keep the order as it stands before this transaction changes it (once per transaction and order).
export async function beginStep(tx: Q, orderId: string) {
  const s = memo(tx);
  if (s.has(orderId)) return;
  s.add(orderId);
  await tx.query(`INSERT INTO order_steps (order_id, before) SELECT $1, ${SNAPSHOT_SQL} WHERE EXISTS (SELECT 1 FROM orders WHERE id = $1)`, [orderId]);
}

// This transaction takes no step for the order: it is creating it, or reverting a step of it.
export const noStep = (tx: object, orderId: string) => { memo(tx).add(orderId); };

// What isn't a step of its own: a note, a link sent (nothing to put back).
const NOT_STEPS = ['note', 'tracking_sent', 'invoice_sent'];

// At the end of an order transaction: a step that changed nothing anyone would undo (no event but the above) is dropped.
export async function dropEmptySteps(tx: Q) {
  await tx.query(`DELETE FROM order_steps s WHERE s.tx_id = txid_current() AND NOT EXISTS (
    SELECT 1 FROM order_events e WHERE e.order_id = s.order_id AND e.tx_id = s.tx_id AND e.kind <> ALL($1))`, [NOT_STEPS]);
}
