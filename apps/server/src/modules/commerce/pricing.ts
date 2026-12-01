// Delivery charges and promotion codes: the ONE place an order's price is worked out, for the website checkout,
// staff orders and orders the AI takes in a chat alike.
import type { Tx } from '../../db/pool.ts';
import { badRequest } from '../../lib/errors.ts';

type Q = Pick<Tx, 'query'>;

// Bangladesh's 64 districts, as the checkout's district list and the couriers spell them.
export const DISTRICTS = [
  'Bagerhat', 'Bandarban', 'Barguna', 'Barishal', 'Bhola', 'Bogura', 'Brahmanbaria', 'Chandpur', 'Chapainawabganj', 'Chattogram',
  'Chuadanga', "Cox's Bazar", 'Cumilla', 'Dhaka', 'Dinajpur', 'Faridpur', 'Feni', 'Gaibandha', 'Gazipur', 'Gopalganj', 'Habiganj',
  'Jamalpur', 'Jashore', 'Jhalokathi', 'Jhenaidah', 'Joypurhat', 'Khagrachhari', 'Khulna', 'Kishoreganj', 'Kurigram', 'Kushtia',
  'Lakshmipur', 'Lalmonirhat', 'Madaripur', 'Magura', 'Manikganj', 'Meherpur', 'Moulvibazar', 'Munshiganj', 'Mymensingh', 'Naogaon',
  'Narail', 'Narayanganj', 'Narsingdi', 'Natore', 'Netrokona', 'Nilphamari', 'Noakhali', 'Pabna', 'Panchagarh', 'Patuakhali',
  'Pirojpur', 'Rajbari', 'Rajshahi', 'Rangamati', 'Rangpur', 'Satkhira', 'Shariatpur', 'Sherpur', 'Sirajganj', 'Sunamganj', 'Sylhet',
  'Tangail', 'Thakurgaon',
] as const;

const ALIASES: Record<string, string> = { chittagong: 'Chattogram', comilla: 'Cumilla', barisal: 'Barishal', bogra: 'Bogura', jessore: 'Jashore', 'coxs bazar': "Cox's Bazar" };
export function canonicalDistrict(input: string | null | undefined): string | null {
  const s = (input ?? '').trim().toLowerCase().replace(/[’']/g, "'");
  if (!s) return null;
  return DISTRICTS.find((d) => d.toLowerCase() === s) ?? ALIASES[s.replace(/'/g, '')] ?? null;
}

export type Zone = { id: string; name: string; districts: string[]; base_fee: number; per_extra_item_fee: number; free_over: number | null; eta: string | null; button_label?: string };

export async function zones(tx: Q): Promise<Zone[]> {
  return (await tx.query<Zone>('SELECT id, name, districts, base_fee, per_extra_item_fee, free_over, eta, button_label FROM shipping_zones WHERE is_active ORDER BY position')).rows;
}

// The zone a district falls in: the first zone listing it, else the first catch-all zone (no districts).
export function zoneFor(all: Zone[], district: string | null | undefined): Zone | null {
  const d = (district ?? '').trim().toLowerCase();
  return all.find((z) => z.districts.some((x) => x.toLowerCase() === d)) ?? all.find((z) => z.districts.length === 0) ?? null;
}

// base + per extra unit across the whole order (3 units = base + 2 × extra), free above the zone's threshold.
export function deliveryFee(zone: Zone | null, totalQuantity: number, subtotal: number): number {
  if (!zone) return 0;
  if (zone.free_over !== null && subtotal >= zone.free_over) return 0;
  const qty = Math.max(1, Math.floor(totalQuantity || 0));
  return zone.base_fee + zone.per_extra_item_fee * (qty - 1);
}

export type Promo = { id: string; code: string; kind: 'percent' | 'fixed' | 'free_shipping'; value: number; min_subtotal: number; max_discount: number | null;
  usage_limit: number | null; per_customer_limit: number | null; used_count: number; starts_at: Date | null; ends_at: Date | null; is_active: boolean };

// The discount a code gives on this order, or a refusal the customer can read.
export async function applyPromo(tx: Q, code: string, subtotal: number, shipping: number, customerId: string | null, now = new Date()) {
  const p = (await tx.query<Promo>('SELECT * FROM promotions WHERE upper(code) = upper($1)', [code.trim()])).rows[0];
  const fail = (m: string) => { throw badRequest('invalid_promo', m); };
  if (!p || !p.is_active) return fail('This code is not valid');
  if (p.starts_at && new Date(p.starts_at) > now) return fail('This code is not active yet');
  if (p.ends_at && new Date(p.ends_at) < now) return fail('This code has expired');
  if (p.usage_limit !== null && p.used_count >= p.usage_limit) return fail('This code has been used up');
  if (subtotal < p.min_subtotal) return fail(`Spend at least ৳${p.min_subtotal} to use this code`);
  if (p.per_customer_limit !== null && customerId) {
    const used = (await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM orders WHERE promotion_id = $1 AND customer_id = $2 AND status <> 'cancelled' AND deleted_at IS NULL`, [p.id, customerId])).rows[0].n;
    if (used >= p.per_customer_limit) return fail('You have already used this code');
  }
  let discount = 0;
  if (p.kind === 'percent') discount = Math.round((subtotal * p.value) / 100);
  else if (p.kind === 'fixed') discount = p.value;
  else discount = shipping;
  if (p.max_discount !== null) discount = Math.min(discount, p.max_discount);
  discount = Math.min(discount, subtotal + shipping);
  return { promotion: p, discount: Math.round(discount * 100) / 100 };
}
