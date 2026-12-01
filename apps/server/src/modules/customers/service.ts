// The one customer record. Checkout, staff orders and inbox conversations all go through findOrCreateCustomer,
// keyed by phone (then email), so the same person is never two customers.
import type { Tx } from '../../db/pool.ts';
import { badRequest, notFound } from '../../lib/errors.ts';
import { newId } from '../../lib/ids.ts';
import { normalizePhone } from '../../lib/phone.ts';
import { canonicalDistrict } from '../commerce/pricing.ts';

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

// ---------------------------------------------------------------- saved addresses (delivery and billing)

export type AddressInput = {
  label?: string | null; name: string; phone?: string | null; address: string; area?: string | null; district: string; postal_code?: string | null;
  // The customer's default for delivery / for billing. Left out when adding: the first address is the default for both.
  // Left out when editing: unchanged.
  is_default?: boolean; is_default_billing?: boolean;
};

// Add (no addressId) or change one of a customer's addresses. Making it a default takes that default off the others.
export async function saveAddress(tx: Q, customerId: string, a: AddressInput, addressId?: string) {
  const district = canonicalDistrict(a.district);
  if (!district) throw badRequest('invalid_district', 'Choose a district');
  const phone = a.phone ? normalizePhone(a.phone) : null;
  if (a.phone && !phone) throw badRequest('invalid_phone', 'Enter a valid Bangladeshi mobile number');
  const others = (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM customer_addresses WHERE customer_id = $1 AND id <> $2', [customerId, addressId ?? ''])).rows[0].n;
  const shipping = a.is_default ?? (addressId ? undefined : others === 0);
  const billing = a.is_default_billing ?? (addressId ? undefined : others === 0);
  if (shipping) await tx.query('UPDATE customer_addresses SET is_default = false WHERE customer_id = $1 AND id <> $2', [customerId, addressId ?? '']);
  if (billing) await tx.query('UPDATE customer_addresses SET is_default_billing = false WHERE customer_id = $1 AND id <> $2', [customerId, addressId ?? '']);
  const vals = [a.label?.trim() || null, a.name.trim(), phone, a.address.trim(), a.area?.trim() || null, district, a.postal_code?.trim() || null];
  if (addressId) {
    const r = await tx.query(`UPDATE customer_addresses SET label = $3, name = $4, phone = $5, address = $6, area = $7, district = $8, postal_code = $9,
        is_default = COALESCE($10, is_default), is_default_billing = COALESCE($11, is_default_billing) WHERE id = $1 AND customer_id = $2 RETURNING id`,
      [addressId, customerId, ...vals, shipping ?? null, billing ?? null]);
    if (!r.rows[0]) throw notFound('No such address');
    return addressId;
  }
  const id = newId('address');
  await tx.query(`INSERT INTO customer_addresses (id, customer_id, label, name, phone, address, area, district, postal_code, is_default, is_default_billing)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`, [id, customerId, ...vals, !!shipping, !!billing]);
  return id;
}

// Make one saved address the default for delivery or for billing.
export async function setDefaultAddress(tx: Q, customerId: string, addressId: string, kind: 'shipping' | 'billing') {
  const col = kind === 'shipping' ? 'is_default' : 'is_default_billing';
  const r = await tx.query<{ id: string }>(`UPDATE customer_addresses SET ${col} = (id = $2) WHERE customer_id = $1 RETURNING id`, [customerId, addressId]);
  if (!r.rows.some((x) => x.id === addressId)) throw notFound('No such address');
}

// A customer who has no saved address yet keeps the one from their order: the delivery address as their default for
// delivery and, unless the order was billed elsewhere, for billing too. Never touches an address book that has entries.
export async function rememberOrderAddresses(tx: Q, orderId: string) {
  const o = (await tx.query<{ customer_id: string | null; customer_name: string; customer_phone: string; shipping_address: string; shipping_area: string | null;
    shipping_district: string; billing_same_as_shipping: boolean; billing_name: string | null; billing_phone: string | null; billing_address: string | null;
    billing_area: string | null; billing_district: string | null }>(
    `SELECT customer_id, customer_name, customer_phone, shipping_address, shipping_area, shipping_district, billing_same_as_shipping,
       billing_name, billing_phone, billing_address, billing_area, billing_district FROM orders WHERE id = $1`, [orderId])).rows[0];
  if (!o?.customer_id) return;
  const has = (await tx.query('SELECT 1 FROM customer_addresses WHERE customer_id = $1 LIMIT 1', [o.customer_id])).rows[0];
  if (has) return;
  const same = o.billing_same_as_shipping || !o.billing_address || !o.billing_district;
  await saveAddress(tx, o.customer_id, { name: o.customer_name, phone: o.customer_phone, address: o.shipping_address, area: o.shipping_area,
    district: o.shipping_district, is_default: true, is_default_billing: same });
  if (!same) {
    await saveAddress(tx, o.customer_id, { label: 'Billing', name: o.billing_name || o.customer_name, phone: o.billing_phone || o.customer_phone,
      address: o.billing_address!, area: o.billing_area, district: o.billing_district!, is_default: false, is_default_billing: true });
  }
}
