// The one customer record. Checkout, staff orders and inbox conversations all go through findOrCreateCustomer,
// keyed by phone (then email), so the same person is never two customers.
import type { Tx } from '../../db/pool.ts';
import { newId } from '../../lib/ids.ts';
import { normalizePhone } from '../../lib/phone.ts';

type Q = Pick<Tx, 'query'>;

export async function findOrCreateCustomer(tx: Q, input: { phone?: string | null; email?: string | null; name?: string | null }) {
  const phone = normalizePhone(input.phone);
  const email = input.email?.trim().toLowerCase() || null;
  if (!phone && !email) return null;
  const existing = (await tx.query<{ id: string; name: string; phone: string | null; email: string | null }>(
    `SELECT id, name, phone, email FROM customers WHERE ($1::text IS NOT NULL AND phone = $1) OR ($2::text IS NOT NULL AND lower(email) = $2)
     ORDER BY (phone = $1) DESC NULLS LAST LIMIT 1`, [phone, email])).rows[0];
  if (existing) {
    // Fill in what we didn't know; never overwrite what the customer (or staff) already set.
    await tx.query(`UPDATE customers SET name = CASE WHEN name = '' THEN $2 ELSE name END,
      phone = COALESCE(phone, $3), email = CASE WHEN email IS NULL AND NOT EXISTS (SELECT 1 FROM customers c WHERE lower(c.email) = $4) THEN $4 ELSE email END,
      updated_at = now() WHERE id = $1`, [existing.id, input.name?.trim() ?? '', phone, email]);
    return existing.id;
  }
  const id = newId('customer');
  await tx.query('INSERT INTO customers (id, name, phone, email) VALUES ($1, $2, $3, $4)', [id, input.name?.trim() ?? '', phone, email]);
  return id;
}

// Delivery history: how often this phone's parcels were refused or returned. Shown on orders to confirm (fake /
// risky COD orders are the costliest mistake a BD shop makes).
export async function deliveryRecord(tx: Q, phone: string | null | undefined) {
  const p = normalizePhone(phone);
  if (!p) return null;
  const r = (await tx.query<{ orders: number; delivered: number; returned: number; cancelled: number }>(
    `SELECT count(*)::int AS orders,
       count(*) FILTER (WHERE o.fulfillment_status = 'delivered' OR o.status = 'completed')::int AS delivered,
       count(*) FILTER (WHERE o.fulfillment_status = 'returned' OR EXISTS (SELECT 1 FROM fulfillments f WHERE f.order_id = o.id AND f.status IN ('returning', 'returned')))::int AS returned,
       count(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled
     FROM orders o WHERE o.customer_phone = $1 AND o.deleted_at IS NULL AND o.status <> 'draft'`, [p])).rows[0];
  const settled = r.delivered + r.returned;
  return { ...r, success_rate: settled ? Math.round((r.delivered / settled) * 100) : null };
}
