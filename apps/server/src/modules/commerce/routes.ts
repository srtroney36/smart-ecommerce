// The storefront's buying API (cart, checkout, order confirmation, tracking) and the admin for delivery zones and
// promotions. Checkout creates orders through the same orders/service.ts as staff and the AI.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.ts';
import { newId } from '../../lib/ids.ts';
import { normalizePhone } from '../../lib/phone.ts';
import { parse, qInt, requireStaff, SYSTEM } from '../../http.ts';
import { createOrder, placeOrder, priceOrder, runOrderTx } from '../orders/service.ts';
import { providerConfigured, startPayment, type Provider } from '../payments/service.ts';
import { canonicalDistrict, deliveryFee, DISTRICTS, zoneFor, zones } from './pricing.ts';

const CartPatch = z.object({
  name: z.string().trim().max(100).optional(), phone: z.string().max(30).optional(), email: z.string().trim().email().or(z.literal('')).optional(),
  address: z.string().trim().max(500).optional(), area: z.string().trim().max(100).optional(), district: z.string().trim().max(60).optional(),
  note: z.string().trim().max(1000).optional(), promo_code: z.string().trim().max(50).nullable().optional(),
  payment_method: z.enum(['cod', 'sslcommerz', 'bkash']).optional(),
});
const Checkout = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(100), phone: z.string().max(30), email: z.string().trim().email().or(z.literal('')).optional(),
  address: z.string().trim().min(3, 'Enter your address').max(500), area: z.string().trim().max(100).optional(), district: z.string().trim().min(2).max(60),
  note: z.string().trim().max(1000).optional(), promo_code: z.string().trim().max(50).nullable().optional(),
  payment_method: z.enum(['cod', 'sslcommerz', 'bkash']).default('cod'),
  items: z.array(z.object({ variant_id: z.string(), quantity: z.number().int().min(1).max(100) })).min(1).max(50),
  // Where the customer came from (a chat's product link, an ad), kept on the order.
  ref: z.string().max(200).optional(),
  // A billing address other than the delivery one (left out: bill the delivery address).
  billing: z.object({
    name: z.string().trim().max(100).optional(), phone: z.string().max(30).optional(),
    address: z.string().trim().min(3).max(500), area: z.string().trim().max(100).optional(), district: z.string().trim().min(2).max(60),
  }).nullable().optional(),
});
const PromoInput = z.object({
  code: z.string().trim().min(2).max(40).regex(/^[A-Za-z0-9_-]+$/), description: z.string().max(300).nullable().optional(),
  kind: z.enum(['percent', 'fixed', 'free_shipping']), value: z.number().min(0).max(1e9).default(0), min_subtotal: z.number().min(0).default(0),
  max_discount: z.number().min(0).nullable().optional(), usage_limit: z.number().int().min(1).nullable().optional(),
  per_customer_limit: z.number().int().min(1).nullable().optional(), starts_at: z.coerce.date().nullable().optional(), ends_at: z.coerce.date().nullable().optional(),
  is_active: z.boolean().default(true),
}).refine((p) => p.kind !== 'percent' || p.value <= 100, 'A percentage is at most 100');
const ZoneInput = z.object({
  name: z.string().trim().min(1).max(80), districts: z.array(z.string()).max(64).default([]), base_fee: z.number().min(0), per_extra_item_fee: z.number().min(0).default(0),
  free_over: z.number().min(0).nullable().optional(), eta: z.string().max(60).nullable().optional(), position: z.number().int().default(0), is_active: z.boolean().default(true),
  button_label: z.string().trim().max(20).default(''),
});

type CartRow = { id: string; customer_id: string | null; name: string | null; phone: string | null; email: string | null; address: string | null; area: string | null;
  district: string | null; note: string | null; promo_code: string | null; payment_method: string | null; completed_order_id: string | null };

export function registerCommerceRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  async function cartView(id: string) {
    const cart = (await db.query<CartRow>('SELECT * FROM carts WHERE id = $1', [id])).rows[0];
    if (!cart) throw notFound('Cart not found');
    const items = (await db.query<{ id: string; variant_id: string; quantity: number; title: string; variant_title: string; handle: string; thumbnail: string | null;
      price: number; compare_at_price: number | null; available: number | null; published: boolean }>(
      `SELECT ci.id, ci.variant_id, ci.quantity, p.title, v.title AS variant_title, p.handle, COALESCE(v.image_url, p.thumbnail) AS thumbnail, v.price, v.compare_at_price,
         CASE WHEN NOT v.manage_inventory OR v.allow_backorder OR p.is_made_to_order THEN NULL ELSE GREATEST(0, v.stock_on_hand - v.stock_reserved) END AS available,
         (p.status = 'published' AND p.deleted_at IS NULL AND v.deleted_at IS NULL) AS published
       FROM cart_items ci JOIN variants v ON v.id = ci.variant_id JOIN products p ON p.id = v.product_id WHERE ci.cart_id = $1 ORDER BY ci.created_at`, [id])).rows;
    const live = items.filter((i) => i.published);
    const subtotal = live.reduce((s, i) => s + i.price * i.quantity, 0);
    let totals = { subtotal, shipping_total: null as number | null, discount_total: 0, total: subtotal };
    let promo_error: string | null = null;
    if (live.length && cart.district) {
      try {
        const p = await priceOrder(db, { items: live.map((i) => ({ variant_id: i.variant_id, quantity: i.quantity })), shipping: { address: '', district: cart.district },
          promo_code: cart.promo_code, storefront: true }, cart.customer_id);
        totals = { subtotal: p.subtotal, shipping_total: p.shipping_total, discount_total: p.discount_total, total: p.total };
      } catch (e) {
        if (e instanceof AppError && e.code === 'invalid_promo') promo_error = e.message; else throw e;
      }
    }
    return {
      cart: { ...cart, items: items.map((i) => ({ ...i, variant_title: i.variant_title === 'Default' ? null : i.variant_title,
        problem: !i.published ? 'unavailable' : i.available !== null && i.available < i.quantity ? 'low_stock' : null })), ...totals, promo_error },
    };
  }

  // ----- shipping -----
  app.get('/store/districts', async () => ({ districts: DISTRICTS }));
  app.get('/store/shipping/quote', async (req) => {
    const q = parse(z.object({ district: z.string().max(60), quantity: qInt(1, 1, 1000), subtotal: z.coerce.number().min(0).default(0) }), req.query);
    const zone = zoneFor(await zones(db), canonicalDistrict(q.district));
    return { zone: zone?.name ?? null, eta: zone?.eta ?? null, fee: deliveryFee(zone, q.quantity, q.subtotal) };
  });
  app.get('/store/shipping/zones', async () => ({ zones: await zones(db) }));

  // ----- carts -----
  app.post('/store/carts', async (req) => {
    const id = newId('cart');
    await db.query('INSERT INTO carts (id, customer_id) VALUES ($1, $2)', [id, req.customer?.id ?? null]);
    return cartView(id);
  });
  app.get('/store/carts/:id', async (req) => cartView((req.params as { id: string }).id));

  app.post('/store/carts/:id/items', async (req) => {
    const { id } = req.params as { id: string };
    const b = parse(z.object({ variant_id: z.string(), quantity: z.number().int().min(1).max(100).default(1) }), req.body);
    const v = (await db.query<{ ok: boolean }>(`SELECT (p.status = 'published' AND p.deleted_at IS NULL AND v.deleted_at IS NULL) AS ok FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1`, [b.variant_id])).rows[0];
    if (!v?.ok) throw badRequest('unknown_variant', 'This product is not available');
    const cart = (await db.query<{ completed_order_id: string | null }>('SELECT completed_order_id FROM carts WHERE id = $1', [id])).rows[0];
    if (!cart) throw notFound('Cart not found');
    if (cart.completed_order_id) throw conflict('cart_completed', 'This cart was already checked out');
    await db.query(`INSERT INTO cart_items (id, cart_id, variant_id, quantity) VALUES ($1, $2, $3, $4)
      ON CONFLICT (cart_id, variant_id) DO UPDATE SET quantity = LEAST(100, cart_items.quantity + EXCLUDED.quantity)`, [newId('cartItem'), id, b.variant_id, b.quantity]);
    await db.query('UPDATE carts SET updated_at = now() WHERE id = $1', [id]);
    return cartView(id);
  });

  app.post('/store/carts/:id/items/:itemId', async (req) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    const { quantity } = parse(z.object({ quantity: z.number().int().min(0).max(100) }), req.body);
    if (quantity === 0) await db.query('DELETE FROM cart_items WHERE id = $1 AND cart_id = $2', [itemId, id]);
    else await db.query('UPDATE cart_items SET quantity = $3 WHERE id = $1 AND cart_id = $2', [itemId, id, quantity]);
    return cartView(id);
  });
  app.delete('/store/carts/:id/items/:itemId', async (req) => {
    const { id, itemId } = req.params as { id: string; itemId: string };
    await db.query('DELETE FROM cart_items WHERE id = $1 AND cart_id = $2', [itemId, id]);
    return cartView(id);
  });

  app.post('/store/carts/:id', async (req) => {
    const { id } = req.params as { id: string };
    const b = parse(CartPatch, req.body);
    const cols = Object.entries(b).filter(([, v]) => v !== undefined);
    if (b.district !== undefined && b.district && !canonicalDistrict(b.district)) throw badRequest('invalid_district', 'Choose a district');
    if (cols.length) {
      await db.query(`UPDATE carts SET ${cols.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, customer_id = COALESCE(customer_id, $${cols.length + 2}), updated_at = now() WHERE id = $1`,
        [id, ...cols.map(([k, v]) => (k === 'district' ? canonicalDistrict(String(v)) : v === '' ? null : v)), req.customer?.id ?? null]);
    }
    return cartView(id);
  });

  // ----- checkout -----
  async function checkout(req: FastifyRequest, b: z.infer<typeof Checkout>, cartId: string | null) {
    const methods = (await ctx.settings.get('checkout')).methods;
    if (!methods[b.payment_method] || (b.payment_method !== 'cod' && !providerConfigured(ctx, b.payment_method as Provider))) {
      throw badRequest('payment_unavailable', 'This payment method is not available');
    }
    if (!normalizePhone(b.phone)) throw badRequest('invalid_phone', 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX)');
    const online = b.payment_method !== 'cod';
    const checkoutSettings = await ctx.settings.get('checkout');
    const autoConfirm = (await ctx.settings.get('orders')).auto_confirm_website;
    const created = await runOrderTx(ctx, async (tx, emit) => {
      const o = await createOrder(tx, {
        status: online ? 'draft' : autoConfirm ? 'confirmed' : 'pending', source: 'website', created_via: 'customer',
        customer: { name: b.name, phone: b.phone, email: b.email || null }, shipping: { address: b.address, area: b.area, district: b.district }, billing: b.billing ?? null,
        customer_note: b.note, payment_method: b.payment_method, items: b.items, promo_code: b.promo_code, storefront: true,
        expires_at: online ? new Date(Date.now() + checkoutSettings.online_payment_minutes * 60_000) : null,
        metadata: b.ref ? { ref: b.ref } : {},
      }, { id: req.customer?.id ?? null, name: 'customer' }, emit);
      if (cartId) await tx.query('UPDATE carts SET completed_order_id = $2, updated_at = now() WHERE id = $1', [cartId, o.id]);
      return o;
    });
    let payment: { redirect_url: string } | null = null;
    if (online) {
      try {
        payment = await startPayment(ctx, created.id, b.payment_method as Provider);
      } catch (e) {
        // The gateway refused: the draft stays (it expires on its own); the customer can try again or pay on delivery.
        ctx.log.warn({ order: created.id, error: String((e as Error).message) }, 'payment start failed');
        throw e;
      }
    }
    return { order: { id: created.id, display_id: created.display_id, total: created.total }, payment };
  }

  app.post('/store/carts/:id/complete', { config: { rateLimit: 'checkout' } }, async (req) => {
    const { id } = req.params as { id: string };
    const cart = (await db.query<CartRow>('SELECT * FROM carts WHERE id = $1', [id])).rows[0];
    if (!cart) throw notFound('Cart not found');
    if (cart.completed_order_id) {
      const o = (await db.query<{ id: string; display_id: number; total: number; status: string; payment_method: string }>('SELECT id, display_id, total, status, payment_method FROM orders WHERE id = $1', [cart.completed_order_id])).rows[0];
      // A repeated click: the same order, and a fresh payment link if it still waits for one.
      const payment = o?.status === 'draft' && o.payment_method !== 'cod' ? await startPayment(ctx, o.id, o.payment_method as Provider) : null;
      return { order: o, payment };
    }
    const items = (await db.query<{ variant_id: string; quantity: number }>('SELECT variant_id, quantity FROM cart_items WHERE cart_id = $1', [id])).rows;
    const merged = { ...cart, ...(req.body as object ?? {}) } as Record<string, unknown>;
    const b = parse(Checkout, { ...Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== null)), items });
    return checkout(req, b, id);
  });

  // "Buy now" and landing pages: check out a list of items without a cart.
  app.post('/store/checkout', { config: { rateLimit: 'checkout' } }, async (req) => checkout(req, parse(Checkout, req.body), null));

  // Retry an online payment, or switch a waiting order to cash on delivery.
  app.post('/store/orders/:id/pay', { config: { rateLimit: 'checkout' } }, async (req) => {
    const { id } = req.params as { id: string };
    const b = parse(z.object({ method: z.enum(['cod', 'sslcommerz', 'bkash']), phone: z.string().max(30) }), req.body);
    const o = (await db.query<{ status: string; customer_phone: string }>('SELECT status, customer_phone FROM orders WHERE id = $1 AND deleted_at IS NULL', [id])).rows[0];
    if (!o || o.customer_phone !== normalizePhone(b.phone)) throw notFound('Order not found');
    if (o.status !== 'draft') throw conflict('already_placed', 'This order is already placed');
    if (b.method === 'cod') {
      if (!(await ctx.settings.get('checkout')).methods.cod) throw badRequest('payment_unavailable');
      const autoConfirm = (await ctx.settings.get('orders')).auto_confirm_website;
      await runOrderTx(ctx, async (tx, emit) => {
        await tx.query(`UPDATE orders SET payment_method = 'cod' WHERE id = $1`, [id]);
        await placeOrder(tx, id, SYSTEM, emit, { confirm: autoConfirm });
      });
      return { order: { id }, payment: null };
    }
    await db.query('UPDATE orders SET payment_method = $2 WHERE id = $1', [id, b.method]);
    return { order: { id }, payment: await startPayment(ctx, id, b.method) };
  });

  // The confirmation page: the order id is unguessable, so it is enough to show what was bought (no address).
  app.get('/store/orders/:id', async (req) => {
    const { id } = req.params as { id: string };
    const o = (await db.query(`SELECT o.id, o.display_id, o.status, o.payment_status, o.fulfillment_status, o.payment_method, o.subtotal, o.shipping_total,
        o.discount_total, o.total, o.paid_total, o.placed_at, o.created_at, o.customer_name, o.shipping_district,
        (SELECT json_agg(json_build_object('title', i.title, 'variant_title', i.variant_title, 'quantity', i.quantity, 'unit_price', i.unit_price, 'thumbnail', i.thumbnail) ORDER BY i.position)
          FROM order_items i WHERE i.order_id = o.id) AS items
      FROM orders o WHERE o.id = $1 AND o.deleted_at IS NULL`, [id])).rows[0];
    if (!o) throw notFound('Order not found');
    return { order: o };
  });

  // The invoice page (a link staff send the customer): the id is unguessable, so it is the key. Everything an invoice
  // shows: the shop, who it's billed and delivered to, the lines, the money and how it was paid.
  app.get('/store/orders/:id/invoice', async (req) => {
    const { id } = req.params as { id: string };
    const o = (await db.query(`SELECT o.id, o.display_id, o.status, o.payment_status, o.payment_method, o.subtotal, o.shipping_total, o.discount_total, o.total,
        o.paid_total, o.refunded_total, GREATEST(0, o.total - (o.paid_total - o.refunded_total)) AS due, o.placed_at, o.created_at, o.promo_code,
        o.customer_name, o.customer_phone, o.customer_email, o.shipping_address, o.shipping_area, o.shipping_district,
        o.billing_same_as_shipping, o.billing_name, o.billing_phone, o.billing_address, o.billing_area, o.billing_district,
        (SELECT json_agg(json_build_object('title', i.title, 'variant_title', i.variant_title, 'sku', i.sku, 'quantity', i.quantity, 'unit_price', i.unit_price) ORDER BY i.position)
          FROM order_items i WHERE i.order_id = o.id) AS items
      FROM orders o WHERE o.id = $1 AND o.deleted_at IS NULL AND o.status NOT IN ('draft', 'cancelled')`, [id])).rows[0];
    if (!o) throw notFound('Invoice not found');
    return { invoice: o, store: await ctx.settings.get('store') };
  });

  // Order tracking by order number + phone: status, the steps so far, and the courier link.
  app.get('/store/track', async (req) => {
    const q = parse(z.object({ order: z.string().regex(/^#?\d{1,12}$/), phone: z.string().max(30) }), req.query);
    const phone = normalizePhone(q.phone);
    const o = (await db.query<{ id: string }>(`SELECT o.id, o.display_id, o.status, o.payment_status, o.fulfillment_status, o.total, o.placed_at, o.confirmed_at,
        o.cancelled_at, o.completed_at, o.order_type, o.production_status,
        (SELECT json_agg(json_build_object('status', f.status, 'courier', f.courier, 'tracking_code', f.tracking_code, 'tracking_url', f.tracking_url,
          'shipped_at', f.shipped_at, 'delivered_at', f.delivered_at) ORDER BY f.created_at) FROM fulfillments f WHERE f.order_id = o.id AND f.status <> 'cancelled') AS parcels,
        (SELECT json_agg(json_build_object('title', i.title, 'variant_title', i.variant_title, 'quantity', i.quantity) ORDER BY i.position) FROM order_items i WHERE i.order_id = o.id) AS items
      FROM orders o WHERE o.display_id = $1 AND o.customer_phone = $2 AND o.deleted_at IS NULL AND o.status <> 'draft'`, [Number(q.order.replace('#', '')), phone])).rows[0];
    if (!o) throw notFound('No order with this number and phone');
    return { order: o };
  });

  // ----- admin: zones and promotions -----
  app.get('/admin/shipping/zones', { preHandler: requireStaff('settings:read') }, async () => ({ zones: (await db.query('SELECT * FROM shipping_zones ORDER BY position')).rows, districts: DISTRICTS }));
  app.post('/admin/shipping/zones', { preHandler: requireStaff('settings:write') }, async (req) => {
    const b = parse(ZoneInput, req.body);
    const id = newId('zone');
    await db.query(`INSERT INTO shipping_zones (id, name, districts, base_fee, per_extra_item_fee, free_over, eta, position, is_active, button_label) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, b.name, b.districts.map((d) => canonicalDistrict(d)).filter(Boolean), b.base_fee, b.per_extra_item_fee, b.free_over ?? null, b.eta ?? null, b.position, b.is_active, b.button_label]);
    return { id };
  });
  app.post('/admin/shipping/zones/:id', { preHandler: requireStaff('settings:write') }, async (req) => {
    const b = parse(ZoneInput, req.body);
    await db.query(`UPDATE shipping_zones SET name = $2, districts = $3, base_fee = $4, per_extra_item_fee = $5, free_over = $6, eta = $7, position = $8, is_active = $9, button_label = $10 WHERE id = $1`,
      [(req.params as { id: string }).id, b.name, b.districts.map((d) => canonicalDistrict(d)).filter(Boolean), b.base_fee, b.per_extra_item_fee, b.free_over ?? null, b.eta ?? null, b.position, b.is_active, b.button_label]);
    return { ok: true };
  });
  app.delete('/admin/shipping/zones/:id', { preHandler: requireStaff('settings:write') }, async (req) => {
    await db.query('DELETE FROM shipping_zones WHERE id = $1', [(req.params as { id: string }).id]);
    return { ok: true };
  });

  app.get('/admin/promotions', { preHandler: requireStaff('promotions:read') }, async () => ({
    promotions: (await db.query(`SELECT p.*, (SELECT COALESCE(sum(o.discount_total), 0) FROM orders o WHERE o.promotion_id = p.id AND o.status NOT IN ('draft', 'cancelled') AND o.deleted_at IS NULL) AS discount_given
      FROM promotions p ORDER BY p.created_at DESC`)).rows,
  }));
  app.post('/admin/promotions', { preHandler: requireStaff('promotions:write') }, async (req) => {
    const b = parse(PromoInput, req.body);
    const id = newId('promotion');
    await db.query(`INSERT INTO promotions (id, code, description, kind, value, min_subtotal, max_discount, usage_limit, per_customer_limit, starts_at, ends_at, is_active)
      VALUES ($1, upper($2), $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [id, b.code, b.description ?? null, b.kind, b.value, b.min_subtotal, b.max_discount ?? null, b.usage_limit ?? null, b.per_customer_limit ?? null, b.starts_at ?? null, b.ends_at ?? null, b.is_active])
      .catch((e: Error) => { if (/unique/i.test(e.message)) throw conflict('code_taken', 'This code already exists'); throw e; });
    return { id };
  });
  app.post('/admin/promotions/:id', { preHandler: requireStaff('promotions:write') }, async (req) => {
    const b = parse(PromoInput, req.body);
    await db.query(`UPDATE promotions SET code = upper($2), description = $3, kind = $4, value = $5, min_subtotal = $6, max_discount = $7, usage_limit = $8,
      per_customer_limit = $9, starts_at = $10, ends_at = $11, is_active = $12, updated_at = now() WHERE id = $1`,
    [(req.params as { id: string }).id, b.code, b.description ?? null, b.kind, b.value, b.min_subtotal, b.max_discount ?? null, b.usage_limit ?? null, b.per_customer_limit ?? null,
      b.starts_at ?? null, b.ends_at ?? null, b.is_active]);
    return { ok: true };
  });
  app.delete('/admin/promotions/:id', { preHandler: requireStaff('promotions:delete') }, async (req) => {
    await db.query('DELETE FROM promotions WHERE id = $1', [(req.params as { id: string }).id]);
    return { ok: true };
  });
}
