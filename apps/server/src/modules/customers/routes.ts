// Admin: customers, with their orders AND their conversations on one page.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { badRequest, notFound } from '../../lib/errors.ts';
import { normalizePhone } from '../../lib/phone.ts';
import { actorOf, parse, qInt, requireStaff } from '../../http.ts';
import { deliveryRecord, findOrCreateCustomer, saveAddress, setDefaultAddress } from './service.ts';

const List = z.object({
  q: z.string().max(100).optional(), tag: z.string().max(50).optional(), blocked: z.enum(['true', 'false']).optional(),
  sort: z.enum(['recent', 'spent', 'orders', 'name']).default('recent'), limit: qInt(50, 1, 200), offset: qInt(0, 0, 1e6),
});

const STATS = `
  (SELECT count(*)::int FROM orders o WHERE o.customer_id = c.id AND o.deleted_at IS NULL AND o.status NOT IN ('draft', 'cancelled')) AS order_count,
  (SELECT COALESCE(sum(o.total), 0) FROM orders o WHERE o.customer_id = c.id AND o.deleted_at IS NULL AND o.status NOT IN ('draft', 'cancelled')) AS total_spent,
  (SELECT max(o.placed_at) FROM orders o WHERE o.customer_id = c.id AND o.deleted_at IS NULL AND o.status <> 'draft') AS last_order_at,
  (SELECT count(*)::int FROM conversations v WHERE v.customer_id = c.id) AS conversation_count`;

export function registerCustomerRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  app.get('/admin/customers', { preHandler: requireStaff('customers:read') }, async (req) => {
    const f = parse(List, req.query);
    const where: string[] = [];
    const vals: unknown[] = [];
    if (f.q) {
      const phone = normalizePhone(f.q);
      vals.push(`%${f.q.replace(/[%_]/g, '')}%`, phone);
      where.push(`(c.name ILIKE $1 OR c.email ILIKE $1 OR c.phone ILIKE $1 OR ($2::text IS NOT NULL AND c.phone = $2))`);
    }
    if (f.tag) { vals.push(f.tag); where.push(`$${vals.length} = ANY(c.tags)`); }
    if (f.blocked) where.push(f.blocked === 'true' ? 'c.is_blocked' : 'NOT c.is_blocked');
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const order = { recent: 'last_order_at DESC NULLS LAST, c.created_at DESC', spent: 'total_spent DESC', orders: 'order_count DESC', name: 'c.name' }[f.sort];
    const count = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM customers c ${w}`, vals)).rows[0].n;
    const rows = await db.query(`SELECT * FROM (SELECT c.id, c.name, c.phone, c.email, c.has_account, c.tags, c.is_blocked, c.created_at, ${STATS}
      FROM customers c ${w}) c ORDER BY ${order} LIMIT ${f.limit} OFFSET ${f.offset}`, vals);
    return { customers: rows.rows, count };
  });

  app.get('/admin/customers/:id', { preHandler: requireStaff('customers:read') }, async (req) => {
    const { id } = req.params as { id: string };
    const c = (await db.query<{ phone: string | null }>(`SELECT c.*, ${STATS},
      COALESCE((SELECT json_agg(a ORDER BY a.is_default DESC, a.is_default_billing DESC, a.created_at) FROM customer_addresses a WHERE a.customer_id = c.id), '[]') AS addresses
      FROM customers c WHERE c.id = $1`, [id])).rows[0];
    if (!c) throw notFound('No such customer');
    delete (c as Record<string, unknown>).password_hash;
    const orders = await db.query(`SELECT id, display_id, status, payment_status, fulfillment_status, total, placed_at, source, order_type
      FROM orders WHERE customer_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 100`, [id]);
    const conversations = await db.query(`SELECT id, channel, name, stage, last_message_at, last_message_preview, needs_human, ai_paused
      FROM conversations WHERE customer_id = $1 ORDER BY last_message_at DESC NULLS LAST`, [id]);
    // The newest order's addresses, offered to save when the address book is empty (customers from before it existed).
    const latest = (await db.query(`SELECT customer_name AS name, customer_phone AS phone, shipping_address AS address, shipping_area AS area, shipping_district AS district,
        billing_same_as_shipping, billing_name, billing_phone, billing_address, billing_area, billing_district
      FROM orders WHERE customer_id = $1 AND deleted_at IS NULL AND status <> 'draft' ORDER BY placed_at DESC NULLS LAST LIMIT 1`, [id])).rows[0] ?? null;
    return { customer: c, orders: orders.rows, conversations: conversations.rows, delivery_record: await deliveryRecord(db, c.phone), latest_address: latest };
  });

  app.post('/admin/customers', { preHandler: requireStaff('customers:write') }, async (req) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(100), phone: z.string().max(30), email: z.string().email().optional() }), req.body);
    if (!normalizePhone(b.phone)) throw badRequest('invalid_phone', 'Enter a valid Bangladeshi mobile number');
    const id = await db.tx((tx) => findOrCreateCustomer(tx, b));
    return { id };
  });

  // ---- the customer's saved addresses (delivery and billing defaults) ----
  const AddressBody = z.object({
    label: z.string().trim().max(40).nullable().optional(), name: z.string().trim().min(1).max(100), phone: z.string().max(30).nullable().optional(),
    address: z.string().trim().min(3).max(500), area: z.string().trim().max(100).nullable().optional(), district: z.string().trim().min(2).max(60),
    postal_code: z.string().trim().max(20).nullable().optional(), is_default: z.boolean().optional(), is_default_billing: z.boolean().optional(),
  });
  const W = { preHandler: requireStaff('customers:write') };
  const ids = (req: { params: unknown }) => req.params as { id: string; aid: string };
  app.post('/admin/customers/:id/addresses', W, async (req) => ({ id: await db.tx((tx) => saveAddress(tx, ids(req).id, parse(AddressBody, req.body))) }));
  app.post('/admin/customers/:id/addresses/:aid', W, async (req) => {
    await db.tx((tx) => saveAddress(tx, ids(req).id, parse(AddressBody, req.body), ids(req).aid));
    return { ok: true };
  });
  app.post('/admin/customers/:id/addresses/:aid/default', W, async (req) => {
    const b = parse(z.object({ for: z.enum(['shipping', 'billing']) }), req.body);
    await db.tx((tx) => setDefaultAddress(tx, ids(req).id, ids(req).aid, b.for));
    return { ok: true };
  });
  app.delete('/admin/customers/:id/addresses/:aid', W, async (req) => {
    await db.query('DELETE FROM customer_addresses WHERE id = $1 AND customer_id = $2', [ids(req).aid, ids(req).id]);
    return { ok: true };
  });

  app.post('/admin/customers/:id', { preHandler: requireStaff('customers:write') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = parse(z.object({
      name: z.string().trim().max(100).optional(), email: z.string().email().nullable().optional(), phone: z.string().max(30).optional(),
      notes: z.string().max(5000).optional(), tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
      is_blocked: z.boolean().optional(), blocked_reason: z.string().max(300).nullable().optional(),
    }), req.body);
    const phone = b.phone !== undefined ? normalizePhone(b.phone) : undefined;
    if (b.phone !== undefined && !phone) throw badRequest('invalid_phone', 'Enter a valid Bangladeshi mobile number');
    const sets: string[] = [];
    const vals: unknown[] = [id];
    const set = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (b.name !== undefined) set('name', b.name);
    if (b.email !== undefined) set('email', b.email?.toLowerCase() ?? null);
    if (phone) set('phone', phone);
    if (b.notes !== undefined) set('notes', b.notes);
    if (b.tags !== undefined) set('tags', b.tags);
    if (b.is_blocked !== undefined) set('is_blocked', b.is_blocked);
    if (b.blocked_reason !== undefined) set('blocked_reason', b.blocked_reason);
    if (!sets.length) return { ok: true };
    const r = await db.query(`UPDATE customers SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, vals).catch((e: Error) => {
      if (/unique/i.test(e.message)) throw badRequest('duplicate', 'Another customer already has this phone or email');
      throw e;
    });
    if (!r.rowCount) throw notFound();
    await db.query(`INSERT INTO audit_log (actor_id, actor_name, action, entity, entity_id, data) VALUES ($1, $2, 'customer.updated', 'customer', $3, $4)`,
      [actorOf(req).id, actorOf(req).name, id, JSON.stringify({ keys: Object.keys(b) })]);
    return { ok: true };
  });
}
