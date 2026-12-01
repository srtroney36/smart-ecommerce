// What the agent can look up, live: products and stock, one product in full, the delivery charge, an order's exact
// total, and an order's status. Every tool reads the same data the storefront and the order system use, so the
// agent can never quote a price or a stock level the shop doesn't have.
import type { Ctx } from '../../context.ts';
import { AppError } from '../../lib/errors.ts';
import { normalizePhone } from '../../lib/phone.ts';
import { canonicalDistrict, deliveryFee, zoneFor, zones } from '../commerce/pricing.ts';
import { getProductByHandle, listProducts, type ProductJson } from '../catalog/service.ts';
import { priceOrder } from '../orders/service.ts';
import type { ToolDef } from './provider.ts';

const obj = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

export const TOOL_DEFS: ToolDef[] = [
  { name: 'search_products', description: 'Find products the shop sells by words (name, kind, brand, use, colour). Returns handles, prices and stock. Use it before naming or recommending any product you have not looked up in this chat.',
    input_schema: obj({ query: { type: 'string', description: 'what to look for, in English or Bangla' } }) },
  { name: 'get_product', description: 'Everything about one product: description, variants with their ids, prices and stock, and the shop\'s own notes (selling points, who it suits, FAQs).',
    input_schema: obj({ handle: { type: 'string' } }) },
  { name: 'delivery_charge', description: 'The delivery charge and time to a district for a number of items.',
    input_schema: obj({ district: { type: 'string' }, quantity: { type: 'integer' } }) },
  { name: 'order_total', description: 'The exact total of an order: items (variant ids and quantities) delivered to a district. Use it before telling the customer any total.',
    input_schema: obj({ items: { type: 'array', items: obj({ variant_id: { type: 'string' }, quantity: { type: 'integer' } }) }, district: { type: 'string' } }) },
  { name: 'order_status', description: 'Where an existing order is, by its number and the phone it was placed with.',
    input_schema: obj({ order_number: { type: 'string' }, phone: { type: 'string' } }) },
];

const stockWord = (available: number | null) => (available === null ? 'available' : available > 5 ? 'in stock' : available > 0 ? `only ${available} left` : 'out of stock');

export function productBrief(p: ProductJson) {
  const prices = p.variants.map((v) => v.price);
  return {
    handle: p.handle, title: p.title, price: Math.min(...prices), max_price: Math.max(...prices),
    compare_at_price: p.variants[0]?.compare_at_price ?? null,
    stock: p.is_made_to_order ? 'made to order' : p.variants.some((v) => v.available === null || v.available > 0) ? 'in stock' : 'out of stock',
  };
}

// Everything the agent's money check needs to know was said by a tool (prices, delivery charges, totals).
export type ToolFacts = { amounts: Set<number>; handles: Set<string>; variants: Map<string, { handle: string; price: number }> };
export const newFacts = (): ToolFacts => ({ amounts: new Set(), handles: new Set(), variants: new Map() });

export function toolRunner(ctx: Ctx, facts: ToolFacts) {
  const noteProduct = (p: ProductJson) => {
    facts.handles.add(p.handle);
    for (const v of p.variants) {
      facts.amounts.add(v.price);
      if (v.compare_at_price) facts.amounts.add(v.compare_at_price);
      facts.variants.set(v.id, { handle: p.handle, price: v.price });
    }
  };
  return async (name: string, input: Record<string, unknown>): Promise<unknown> => {
    switch (name) {
      case 'search_products': {
        const q = String(input.query ?? '').slice(0, 100);
        let r = await listProducts(ctx.db, { q, status: 'published', limit: 8, offset: 0 });
        // No title match: try each word (a customer's "red cotton saree" should still find "Cotton Saree — Red").
        if (!r.products.length) {
          const words = q.split(/\s+/).filter((w) => w.length > 2).slice(0, 4);
          const seen = new Map<string, ProductJson>();
          for (const w of words) for (const p of (await listProducts(ctx.db, { q: w, status: 'published', limit: 5, offset: 0 })).products) seen.set(p.id, p);
          r = { ...r, products: [...seen.values()].slice(0, 8) };
        }
        r.products.forEach(noteProduct);
        return { products: r.products.map((p) => ({ ...productBrief(p), variants: p.variants.map((v) => ({ id: v.id, title: v.title, price: v.price, stock: stockWord(p.is_made_to_order ? null : v.available) })) })) };
      }
      case 'get_product': {
        const p = await getProductByHandle(ctx.db, String(input.handle ?? ''));
        if (!p) return { error: 'no such product' };
        noteProduct(p);
        return {
          ...productBrief(p), subtitle: p.subtitle ?? null, description: String(p.description ?? '').slice(0, 1500), made_to_order: p.is_made_to_order,
          brand: (p.brand as { name?: string } | null)?.name ?? null, image: p.thumbnail,
          variants: p.variants.map((v) => ({ id: v.id, title: v.title, options: v.options, price: v.price, compare_at_price: v.compare_at_price, stock: stockWord(p.is_made_to_order ? null : v.available) })),
          shop_notes: p.ai_notes,
        };
      }
      case 'delivery_charge': {
        const district = canonicalDistrict(String(input.district ?? ''));
        if (!district) return { error: 'unknown district: ask the customer for their district' };
        const qty = Math.max(1, Math.min(100, Number(input.quantity) || 1));
        const z = zoneFor(await zones(ctx.db), district);
        const fee = deliveryFee(z, qty, 0);
        facts.amounts.add(fee);
        return { district, zone: z?.name ?? null, fee, eta: z?.eta ?? null, free_over: z?.free_over ?? null };
      }
      case 'order_total': {
        const items = (Array.isArray(input.items) ? input.items : []).slice(0, 20).map((i) => ({ variant_id: String((i as { variant_id?: string }).variant_id ?? ''), quantity: Math.max(1, Math.min(100, Number((i as { quantity?: number }).quantity) || 1)) }));
        const district = canonicalDistrict(String(input.district ?? ''));
        if (!district) return { error: 'unknown district: ask the customer for their district' };
        try {
          const p = await priceOrder(ctx.db, { items, shipping: { address: '', district }, storefront: true }, null);
          for (const n of [p.subtotal, p.shipping_total, p.total]) facts.amounts.add(n);
          for (const l of p.lines) { facts.amounts.add(l.unit_price * l.quantity); if (l.variant) facts.variants.set(l.variant.id, { handle: '', price: l.unit_price }); }
          return { subtotal: p.subtotal, delivery: p.shipping_total, total: p.total, zone: p.zone?.name ?? null,
            lines: p.lines.map((l) => ({ variant_id: l.variant?.id, title: l.title, variant: l.variant_title, quantity: l.quantity, unit_price: l.unit_price })) };
        } catch (e) {
          return { error: e instanceof AppError ? e.message : 'could not price this order' };
        }
      }
      case 'order_status': {
        const phone = normalizePhone(String(input.phone ?? ''));
        const num = Number(String(input.order_number ?? '').replace(/\D/g, ''));
        if (!phone || !num) return { error: 'need the order number and the phone number used for it' };
        const o = (await ctx.db.query(`SELECT o.display_id, o.status, o.payment_status, o.fulfillment_status, o.total, o.placed_at,
          (SELECT json_agg(json_build_object('status', f.status, 'courier', f.courier, 'tracking_url', f.tracking_url)) FROM fulfillments f WHERE f.order_id = o.id AND f.status <> 'cancelled') AS parcels
          FROM orders o WHERE o.display_id = $1 AND o.customer_phone = $2 AND o.deleted_at IS NULL AND o.status <> 'draft'`, [num, phone])).rows[0];
        return o ?? { error: 'no order with this number and phone' };
      }
      default:
        return { error: `unknown tool ${name}` };
    }
  };
}
