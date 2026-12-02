// The ONLY code that changes stock. Every change is a stock_movements row plus the matching change to
// variants.stock_on_hand, in the caller's transaction, so the ledger and the number on the variant cannot drift.
// Reservations (units promised to open orders) work the same way against stock_reserved.
//
// Variants that don't track stock (manage_inventory = false) and custom order lines (no variant) are skipped by
// every function here: callers don't need to check.
import type { Tx } from '../../db/pool.ts';
import { conflict } from '../../lib/errors.ts';
import { newId } from '../../lib/ids.ts';

export type MovementReason = 'restock' | 'opening' | 'found' | 'sale' | 'sale_reversed' | 'return' | 'damage' | 'shrinkage' | 'count' | 'adjustment';

type VariantStock = { id: string; manage_inventory: boolean; allow_backorder: boolean; stock_on_hand: number; stock_reserved: number; is_made_to_order: boolean; title: string };

async function lockVariant(tx: Tx, variantId: string): Promise<VariantStock | null> {
  const r = await tx.query<VariantStock>(
    `SELECT v.id, v.manage_inventory, v.allow_backorder, v.stock_on_hand, v.stock_reserved, p.is_made_to_order,
       p.title || CASE WHEN v.title <> 'Default' THEN ' — ' || v.title ELSE '' END AS title
     FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1 FOR UPDATE OF v`, [variantId]);
  return r.rows[0] ?? null;
}

export async function moveStock(tx: Tx, m: {
  variant_id: string; delta: number; reason: MovementReason; ref_type?: string | null; ref_id?: string | null;
  note?: string | null; actor_id?: string | null; at?: Date;
}) {
  if (!Number.isInteger(m.delta) || m.delta === 0) return null;
  const v = await lockVariant(tx, m.variant_id);
  if (!v || !v.manage_inventory) return null;
  const id = newId('movement');
  await tx.query(`INSERT INTO stock_movements (id, variant_id, delta, reason, ref_type, ref_id, note, actor_id, at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
  [id, m.variant_id, m.delta, m.reason, m.ref_type ?? null, m.ref_id ?? null, m.note ?? null, m.actor_id ?? null, m.at ?? new Date()]);
  await tx.query('UPDATE variants SET stock_on_hand = stock_on_hand + $2, updated_at = now() WHERE id = $1', [m.variant_id, m.delta]);
  return id;
}

// Can this many more units be promised? Untracked stock, backorders and made-to-order products always can.
export const canPromise = (v: Pick<VariantStock, 'manage_inventory' | 'allow_backorder' | 'stock_on_hand' | 'stock_reserved' | 'is_made_to_order'>, qty: number) =>
  !v.manage_inventory || v.allow_backorder || v.is_made_to_order || v.stock_on_hand - v.stock_reserved >= qty;

// Hold units for an order line. Refused (409 out_of_stock) when the units aren't there, unless `force` (staff
// taking an order they know they can fill: it is then a backorder, shown in Stock health).
export async function reserve(tx: Tx, r: { order_item_id: string; order_id: string; variant_id: string; quantity: number; force?: boolean }) {
  const v = await lockVariant(tx, r.variant_id);
  if (!v || !v.manage_inventory) return false;
  if (!r.force && !canPromise(v, r.quantity)) {
    throw conflict('out_of_stock', `Only ${Math.max(0, v.stock_on_hand - v.stock_reserved)} left of ${v.title}`, {
      variant_id: r.variant_id, available: Math.max(0, v.stock_on_hand - v.stock_reserved), requested: r.quantity,
    });
  }
  // A line already holding some units (part of it went out and came back to go again) holds these too.
  await tx.query(`INSERT INTO stock_reservations (order_item_id, variant_id, order_id, quantity) VALUES ($1, $2, $3, $4)
    ON CONFLICT (order_item_id) DO UPDATE SET quantity = stock_reservations.quantity + EXCLUDED.quantity`, [r.order_item_id, r.variant_id, r.order_id, r.quantity]);
  await tx.query('UPDATE variants SET stock_reserved = stock_reserved + $2 WHERE id = $1', [r.variant_id, r.quantity]);
  return true;
}

// Allocate a line: reserve its units only if they are really on the shelf (backorder settings don't count here).
// 'untracked': the variant doesn't track stock, nothing to hold. 'short': not enough free units, nothing reserved;
// the caller decides whether that refuses the order or leaves the line unallocated.
export async function tryReserve(tx: Tx, r: { order_item_id: string; order_id: string; variant_id: string; quantity: number }) {
  const v = await lockVariant(tx, r.variant_id);
  if (!v || !v.manage_inventory) return { result: 'untracked' as const, variant: v };
  if (v.stock_on_hand - v.stock_reserved < r.quantity) return { result: 'short' as const, variant: v };
  await tx.query(`INSERT INTO stock_reservations (order_item_id, variant_id, order_id, quantity) VALUES ($1, $2, $3, $4)
    ON CONFLICT (order_item_id) DO UPDATE SET quantity = stock_reservations.quantity + EXCLUDED.quantity`, [r.order_item_id, r.variant_id, r.order_id, r.quantity]);
  await tx.query('UPDATE variants SET stock_reserved = stock_reserved + $2 WHERE id = $1', [r.variant_id, r.quantity]);
  return { result: 'reserved' as const, variant: v };
}

// Release up to `quantity` reserved units of one line (all of it when omitted): the line shipped (the units
// leave as a sale movement instead) or the order was cancelled.
export async function release(tx: Tx, orderItemId: string, quantity?: number) {
  const r = (await tx.query<{ variant_id: string; quantity: number }>(
    'SELECT variant_id, quantity FROM stock_reservations WHERE order_item_id = $1 FOR UPDATE', [orderItemId])).rows[0];
  if (!r) return 0;
  const n = Math.min(r.quantity, quantity ?? r.quantity);
  if (n <= 0) return 0;
  if (n === r.quantity) await tx.query('DELETE FROM stock_reservations WHERE order_item_id = $1', [orderItemId]);
  else await tx.query('UPDATE stock_reservations SET quantity = quantity - $2 WHERE order_item_id = $1', [orderItemId, n]);
  await tx.query('UPDATE variants SET stock_reserved = GREATEST(0, stock_reserved - $2) WHERE id = $1', [r.variant_id, n]);
  return n;
}

export async function releaseOrder(tx: Tx, orderId: string) {
  const items = await tx.query<{ order_item_id: string }>('SELECT order_item_id FROM stock_reservations WHERE order_id = $1', [orderId]);
  for (const i of items.rows) await release(tx, i.order_item_id);
}

// Goods arrive: a FIFO cost layer and the matching "in" movement, together.
export async function receiveBatch(tx: Tx, b: {
  variant_id: string; quantity: number; unit_cost: number; freight_total?: number; received_at?: Date;
  source?: 'restock' | 'opening' | 'found'; supplier_id?: string | null; supplier_name?: string | null; note?: string | null;
  actor_id?: string | null; ledger_entry_id?: string | null;
}) {
  if (!Number.isInteger(b.quantity) || b.quantity <= 0) throw conflict('invalid_quantity', 'Quantity must be a whole number above zero');
  const freight = b.freight_total ?? 0;
  const landed = (b.unit_cost * b.quantity + freight) / b.quantity;
  const id = newId('batch');
  const at = b.received_at ?? new Date();
  const source = b.source ?? 'restock';
  await tx.query(`INSERT INTO stock_batches (id, variant_id, received_at, quantity, unit_cost, freight_total, landed_unit_cost, source,
      supplier_id, supplier_name, note, ledger_entry_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
  [id, b.variant_id, at, b.quantity, b.unit_cost, freight, landed, source, b.supplier_id ?? null, b.supplier_name ?? null, b.note ?? null,
    b.ledger_entry_id ?? null, b.actor_id ?? null]);
  await moveStock(tx, { variant_id: b.variant_id, delta: b.quantity, reason: source, ref_type: 'batch', ref_id: id, note: b.note, actor_id: b.actor_id, at });
  return { id, landed_unit_cost: landed };
}

// The shelf counted (or a stock number given in an import): what's there now. More than the books say: the extra
// units get a cost layer at unit_cost (found); fewer: the missing ones are written off as a count. Returns the change.
export async function countStock(tx: Tx, variantId: string, counted: number, o: { unit_cost: number; note?: string | null; actor_id?: string | null }) {
  const v = (await tx.query<{ stock_on_hand: number; manage_inventory: boolean }>('SELECT stock_on_hand, manage_inventory FROM variants WHERE id = $1 FOR UPDATE', [variantId])).rows[0];
  if (!v?.manage_inventory) return 0;
  const delta = counted - v.stock_on_hand;
  if (delta > 0) await receiveBatch(tx, { variant_id: variantId, quantity: delta, unit_cost: o.unit_cost, source: 'found', note: o.note ?? 'Found in a stock count', actor_id: o.actor_id ?? null });
  else if (delta < 0) await moveStock(tx, { variant_id: variantId, delta, reason: 'count', ref_type: 'manual', note: o.note ?? 'Stock count', actor_id: o.actor_id ?? null });
  return delta;
}
