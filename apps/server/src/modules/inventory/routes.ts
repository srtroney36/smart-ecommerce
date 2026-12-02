// Admin stock: the stock list, one variant's batches and movements, restocks (optionally paid from the cash book),
// adjustments and write-offs, suppliers, and Stock health (does the shelf agree with the books?).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { badRequest, conflict, notFound } from '../../lib/errors.ts';
import { newId } from '../../lib/ids.ts';
import { shopDay } from '../../lib/time.ts';
import { actorOf, parse, qBool, qInt, requireStaff } from '../../http.ts';
import { advanceBalance, resolveAccount } from '../accounting/books.ts';
import { costVariants } from './costing.ts';
import { moveStock, receiveBatch } from './stock.ts';

const Restock = z.object({
  variant_id: z.string(), quantity: z.number().int().min(1).max(1e6), unit_cost: z.number().min(0).max(1e9),
  freight_total: z.number().min(0).max(1e9).default(0), received_at: z.coerce.date().optional(),
  supplier_id: z.string().nullable().optional(), note: z.string().max(500).nullable().optional(),
  // Paid now from the business's cash: also writes the cash-book row (inventory purchase), linked to the batch.
  paid: z.boolean().default(true),
  // Where the cash came from (default: the default account), and how much of an advance already paid to this supplier
  // this restock uses up (the rest is paid now).
  account_id: z.string().nullable().optional(),
  advance_applied: z.number().min(0).max(1e9).default(0),
  // Also make this the variant's fallback cost price.
  update_cost_price: z.boolean().default(true),
});
const Adjust = z.object({
  variant_id: z.string(),
  // Either a change (+/-) or the counted quantity on the shelf.
  delta: z.number().int().min(-1e6).max(1e6).optional(), counted: z.number().int().min(0).max(1e6).optional(),
  reason: z.enum(['damage', 'shrinkage', 'count', 'found', 'adjustment']),
  unit_cost: z.number().min(0).max(1e9).optional(), note: z.string().max(500).nullable().optional(),
}).refine((b) => (b.delta !== undefined) !== (b.counted !== undefined), 'Give either a change or the counted quantity');

export function registerInventoryRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  app.get('/admin/inventory', { preHandler: requireStaff('inventory:read') }, async (req) => {
    const q = parse(z.object({ q: z.string().max(100).optional(), low: qBool, limit: qInt(100, 1, 500), offset: qInt(0, 0, 1e6) }), req.query);
    const where = ['v.deleted_at IS NULL', 'p.deleted_at IS NULL'];
    const vals: unknown[] = [];
    if (q.q) { vals.push(`%${q.q.replace(/[%_]/g, '')}%`); where.push(`(p.title ILIKE $1 OR v.sku ILIKE $1 OR v.title ILIKE $1)`); }
    if (q.low) where.push('v.manage_inventory AND v.stock_on_hand - v.stock_reserved <= v.low_stock_threshold');
    const w = where.join(' AND ');
    const count = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM variants v JOIN products p ON p.id = v.product_id WHERE ${w}`, vals)).rows[0].n;
    const rows = (await db.query<{ id: string }>(`SELECT v.id, v.product_id, p.title AS product_title, v.title, v.sku, COALESCE(v.image_url, p.thumbnail) AS thumbnail,
        v.manage_inventory, v.allow_backorder, v.stock_on_hand, v.stock_reserved, v.stock_on_hand - v.stock_reserved AS available, v.low_stock_threshold,
        v.price, v.cost_price, p.is_made_to_order, p.status
      FROM variants v JOIN products p ON p.id = v.product_id WHERE ${w} ORDER BY p.title, v.position LIMIT ${q.limit} OFFSET ${q.offset}`, vals)).rows;
    const costing = await costVariants(db, rows.map((r) => r.id));
    return {
      variants: rows.map((r) => ({ ...r, stock_value: costing.get(r.id)?.remaining_value ?? 0, uncosted_units: costing.get(r.id)?.uncosted_units ?? 0 })),
      count,
    };
  });

  app.get('/admin/inventory/variants/:id', { preHandler: requireStaff('inventory:read') }, async (req) => {
    const { id } = req.params as { id: string };
    const v = (await db.query(`SELECT v.*, p.title AS product_title FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1`, [id])).rows[0];
    if (!v) throw notFound('No such variant');
    const costing = (await costVariants(db, [id])).get(id)!;
    const batches = (await db.query<{ id: string }>('SELECT b.*, s.name AS supplier FROM stock_batches b LEFT JOIN suppliers s ON s.id = b.supplier_id WHERE b.variant_id = $1 ORDER BY b.received_at', [id])).rows;
    const movements = (await db.query(`SELECT m.*, (SELECT o.display_id FROM order_items i JOIN orders o ON o.id = i.order_id WHERE m.ref_type = 'order_item' AND i.id = m.ref_id) AS order_display_id
      FROM stock_movements m WHERE m.variant_id = $1 ORDER BY m.at DESC, m.id DESC LIMIT 200`, [id])).rows;
    const reservations = (await db.query(`SELECT r.*, o.display_id FROM stock_reservations r JOIN orders o ON o.id = r.order_id WHERE r.variant_id = $1 ORDER BY r.created_at`, [id])).rows;
    return {
      variant: v,
      batches: batches.map((b) => ({ ...b, ...(costing.batches.find((x) => x.id === b.id) ?? {}) })),
      movements, reservations,
      value: { remaining_units: costing.remaining_units, remaining_value: costing.remaining_value, uncosted_units: costing.uncosted_units, write_off_cost: costing.write_off_cost },
    };
  });

  app.post('/admin/inventory/restock', { preHandler: requireStaff('inventory:write') }, async (req) => {
    const b = parse(Restock, req.body);
    const actor = actorOf(req);
    const out = await db.tx(async (tx) => {
      const v = (await tx.query<{ manage_inventory: boolean; title: string }>(
        `SELECT v.manage_inventory, p.title || CASE WHEN v.title <> 'Default' THEN ' — ' || v.title ELSE '' END AS title FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1 AND v.deleted_at IS NULL`, [b.variant_id])).rows[0];
      if (!v) throw notFound('No such variant');
      if (!v.manage_inventory) throw badRequest('not_tracked', 'This variant does not track stock');
      const supplier = b.supplier_id ? (await tx.query<{ name: string }>('SELECT name FROM suppliers WHERE id = $1', [b.supplier_id])).rows[0] : null;
      if (b.supplier_id && !supplier) throw badRequest('unknown_supplier');
      const at = b.received_at ?? new Date();
      let ledgerId: string | null = null;
      const total = Math.round((b.unit_cost * b.quantity + b.freight_total) * 100) / 100;
      // An advance already paid to the supplier covers part of the cost; only the rest leaves an account now.
      const applied = b.advance_applied;
      if (applied > 0) {
        if (!b.supplier_id) throw badRequest('supplier_required', 'Choose the supplier whose advance this uses');
        if (applied > total + 0.005) throw badRequest('advance_too_big', 'The advance used is more than this restock costs');
        if (applied > (await advanceBalance(tx, b.supplier_id)) + 0.005) throw conflict('advance_exceeded', 'That supplier has not been paid that much in advance');
      }
      const cash = Math.round((total - applied) * 100) / 100;
      if (b.paid && cash > 0) {
        ledgerId = newId('ledger');
        const account = await resolveAccount(tx, b.account_id);
        await tx.query(`INSERT INTO ledger_entries (id, entry_date, direction, category, amount, description, account_id, supplier_id, source_type, created_by) VALUES ($1, $2, 'out', 'inventory_purchase', $3, $4, $5, $6, 'restock', $7)`,
          [ledgerId, shopDay(at), cash, `Restock: ${b.quantity} × ${v.title}${supplier ? ` from ${supplier.name}` : ''}${applied > 0 ? ` (after ৳${applied} advance)` : ''}`, account, b.supplier_id ?? null, actor.id]);
      }
      const batch = await receiveBatch(tx, { variant_id: b.variant_id, quantity: b.quantity, unit_cost: b.unit_cost, freight_total: b.freight_total, received_at: at,
        source: 'restock', supplier_id: b.supplier_id ?? null, supplier_name: supplier?.name ?? null, note: b.note, actor_id: actor.id, ledger_entry_id: ledgerId });
      if (applied > 0) await tx.query('UPDATE stock_batches SET advance_applied = $2 WHERE id = $1', [batch.id, applied]);
      if (ledgerId) await tx.query('UPDATE ledger_entries SET source_id = $2 WHERE id = $1', [ledgerId, batch.id]);
      if (b.update_cost_price) await tx.query('UPDATE variants SET cost_price = $2 WHERE id = $1', [b.variant_id, Math.round(batch.landed_unit_cost * 100) / 100]);
      return batch;
    });
    return { batch_id: out.id, landed_unit_cost: out.landed_unit_cost };
  });

  // Remove a restock entered by mistake: only while none of its units has been used.
  app.delete('/admin/inventory/batches/:id', { preHandler: requireStaff('inventory:delete') }, async (req) => {
    const { id } = req.params as { id: string };
    await db.tx(async (tx) => {
      const b = (await tx.query<{ variant_id: string; quantity: number; ledger_entry_id: string | null }>('SELECT variant_id, quantity, ledger_entry_id FROM stock_batches WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (!b) throw notFound('No such batch');
      const c = (await costVariants(tx, [b.variant_id])).get(b.variant_id)!;
      const fifo = c.batches.find((x) => x.id === id);
      if (!fifo || fifo.remaining < b.quantity) throw conflict('batch_used', 'Some of this batch has already been sold or written off; correct it with an adjustment instead');
      const avail = (await tx.query<{ a: number }>('SELECT stock_on_hand - stock_reserved AS a FROM variants WHERE id = $1', [b.variant_id])).rows[0].a;
      if (avail < b.quantity) throw conflict('batch_reserved', 'Units of this batch are reserved for open orders');
      await moveStock(tx, { variant_id: b.variant_id, delta: -b.quantity, reason: 'adjustment', ref_type: 'batch_deleted', ref_id: id, note: 'Restock entered by mistake', actor_id: actorOf(req).id });
      await tx.query(`DELETE FROM stock_movements WHERE ref_type = 'batch' AND ref_id = $1`, [id]);
      // Both the batch's own movement and its reversal go: the ledger reads as if it never happened.
      await tx.query(`DELETE FROM stock_movements WHERE ref_type = 'batch_deleted' AND ref_id = $1`, [id]);
      await tx.query('DELETE FROM stock_batches WHERE id = $1', [id]);
      if (b.ledger_entry_id) await tx.query('DELETE FROM ledger_entries WHERE id = $1', [b.ledger_entry_id]);
    });
    return { ok: true };
  });

  app.post('/admin/inventory/adjust', { preHandler: requireStaff('inventory:write') }, async (req) => {
    const b = parse(Adjust, req.body);
    const actor = actorOf(req);
    await db.tx(async (tx) => {
      const v = (await tx.query<{ stock_on_hand: number; manage_inventory: boolean; cost_price: number }>('SELECT stock_on_hand, manage_inventory, cost_price FROM variants WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [b.variant_id])).rows[0];
      if (!v) throw notFound('No such variant');
      if (!v.manage_inventory) throw badRequest('not_tracked', 'This variant does not track stock');
      const delta = b.delta ?? b.counted! - v.stock_on_hand;
      if (delta === 0) return;
      if (delta > 0) {
        // Units that appear (found in a count) get a cost layer, so later sales are costed.
        await receiveBatch(tx, { variant_id: b.variant_id, quantity: delta, unit_cost: b.unit_cost ?? v.cost_price, source: 'found', note: b.note ?? 'Found in a stock count', actor_id: actor.id });
      } else {
        const reason = b.reason === 'found' ? 'count' : b.reason;
        await moveStock(tx, { variant_id: b.variant_id, delta, reason, ref_type: 'manual', note: b.note, actor_id: actor.id });
      }
    });
    return { ok: true };
  });

  // ----- suppliers -----
  const Supplier = z.object({ name: z.string().trim().min(1).max(120), phone: z.string().max(40).nullable().optional(), note: z.string().max(500).nullable().optional(), is_active: z.boolean().default(true) });
  app.get('/admin/suppliers', { preHandler: requireStaff('inventory:read') }, async () => ({
    suppliers: (await db.query(`SELECT s.*, (SELECT COALESCE(sum(b.quantity * b.landed_unit_cost), 0) FROM stock_batches b WHERE b.supplier_id = s.id) AS purchased
      FROM suppliers s ORDER BY s.is_active DESC, s.name`)).rows,
  }));
  app.post('/admin/suppliers', { preHandler: requireStaff('inventory:write') }, async (req) => {
    const b = parse(Supplier, req.body);
    const id = newId('supplier');
    await db.query('INSERT INTO suppliers (id, name, phone, note, is_active) VALUES ($1, $2, $3, $4, $5)', [id, b.name, b.phone ?? null, b.note ?? null, b.is_active]);
    return { id };
  });
  app.post('/admin/suppliers/:id', { preHandler: requireStaff('inventory:write') }, async (req) => {
    const b = parse(Supplier, req.body);
    await db.query('UPDATE suppliers SET name = $2, phone = $3, note = $4, is_active = $5 WHERE id = $1', [(req.params as { id: string }).id, b.name, b.phone ?? null, b.note ?? null, b.is_active]);
    return { ok: true };
  });

  // ----- stock health: detection only, never changes data -----
  app.get('/admin/inventory/health', { preHandler: requireStaff('inventory:read') }, async () => {
    const ledgerDrift = (await db.query(`SELECT v.id, p.title AS product_title, v.title, v.stock_on_hand, COALESCE(m.s, 0)::int AS ledger
      FROM variants v JOIN products p ON p.id = v.product_id LEFT JOIN (SELECT variant_id, sum(delta) AS s FROM stock_movements GROUP BY variant_id) m ON m.variant_id = v.id
      WHERE v.manage_inventory AND v.deleted_at IS NULL AND v.stock_on_hand <> COALESCE(m.s, 0)`)).rows;
    const reservedDrift = (await db.query(`SELECT v.id, p.title AS product_title, v.title, v.stock_reserved, COALESCE(r.s, 0)::int AS reservations
      FROM variants v JOIN products p ON p.id = v.product_id LEFT JOIN (SELECT variant_id, sum(quantity) AS s FROM stock_reservations GROUP BY variant_id) r ON r.variant_id = v.id
      WHERE v.manage_inventory AND v.stock_reserved <> COALESCE(r.s, 0)`)).rows;
    const oversold = (await db.query(`SELECT v.id, p.title AS product_title, v.title, v.stock_on_hand, v.stock_reserved FROM variants v JOIN products p ON p.id = v.product_id
      WHERE v.manage_inventory AND v.deleted_at IS NULL AND v.stock_reserved > v.stock_on_hand ORDER BY v.stock_reserved - v.stock_on_hand DESC`)).rows;
    const negative = (await db.query(`SELECT v.id, p.title AS product_title, v.title, v.stock_on_hand FROM variants v JOIN products p ON p.id = v.product_id WHERE v.manage_inventory AND v.stock_on_hand < 0`)).rows;
    const low = (await db.query(`SELECT v.id, p.title AS product_title, v.title, v.stock_on_hand - v.stock_reserved AS available, v.low_stock_threshold
      FROM variants v JOIN products p ON p.id = v.product_id WHERE v.manage_inventory AND v.deleted_at IS NULL AND p.deleted_at IS NULL AND p.status = 'published'
      AND NOT p.is_made_to_order AND v.stock_on_hand - v.stock_reserved <= v.low_stock_threshold ORDER BY v.stock_on_hand - v.stock_reserved LIMIT 100`)).rows;
    const expiredDrafts = (await db.query(`SELECT id, display_id, expires_at FROM orders WHERE status = 'draft' AND expires_at < now() AND deleted_at IS NULL`)).rows;
    return { ledger_drift: ledgerDrift, reserved_drift: reservedDrift, oversold, negative, low_stock: low, expired_drafts: expiredDrafts,
      ok: !ledgerDrift.length && !reservedDrift.length && !negative.length };
  });
}
