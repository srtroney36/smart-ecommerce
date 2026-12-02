// Orders: every change goes through here. Each function runs inside the caller's transaction, checks the state
// machine (state.ts), does the real work (stock, money, parcels), writes the timeline, and re-derives the stored
// statuses. Events are collected and published by runOrderTx only after the transaction commits.
import type { Ctx } from '../../context.ts';
import type { Tx } from '../../db/pool.ts';
import type { EventMap, EventName } from '../../lib/events.ts';
import { badRequest, conflict, forbidden, notFound } from '../../lib/errors.ts';
import { newId } from '../../lib/ids.ts';
import { normalizePhone } from '../../lib/phone.ts';
import type { Actor } from '../../http.ts';
import { applyPromo, canonicalDistrict, deliveryFee, zoneFor, zones } from '../commerce/pricing.ts';
import { findOrCreateCustomer, rememberOrderAddresses } from '../customers/service.ts';
import { moveStock, release, releaseOrder, reserve, tryReserve } from '../inventory/stock.ts';
import {
  allRemaining, derive, guard, holdsStock, isProductionType, netPaid, outstanding, parcelGuard, refundable, remainingToFulfil,
  type OrderAction, type OrderState, type OrderType, type ParcelAction, type ParcelRow,
} from './state.ts';
import { beginStep, dropEmptySteps, noStep } from './steps.ts';

export type Emit = <K extends EventName>(name: K, payload: EventMap[K]) => void;

// Run order work in one transaction and publish its events after it commits.
export async function runOrderTx<T>(ctx: Ctx, fn: (tx: Tx, emit: Emit) => Promise<T>): Promise<T> {
  const queued: [EventName, unknown][] = [];
  const emit: Emit = (name, payload) => { queued.push([name, payload]); };
  const out = await ctx.db.tx(async (tx) => {
    const r = await fn(tx, emit);
    await dropEmptySteps(tx);
    return r;
  });
  for (const [name, payload] of queued) ctx.events.publish(name, payload as never);
  return out;
}

const refuse = (r: { code: string; message: string } | null) => { if (r) throw conflict(r.code, r.message); };

export async function addEvent(tx: Pick<Tx, 'query'>, orderId: string, kind: string, data: Record<string, unknown>, actor: Actor) {
  await tx.query('INSERT INTO order_events (order_id, kind, data, actor_id, actor_name) VALUES ($1, $2, $3, $4, $5)',
    [orderId, kind, JSON.stringify(data), actor.id, actor.name]);
}

export type OrderRow = {
  id: string; display_id: number; status: OrderState['status']; order_type: OrderType; production_status: OrderState['production_status'];
  payment_method: string; on_hold: boolean; total: number; subtotal: number; shipping_total: number; discount_total: number;
  customer_id: string | null; customer_name: string; customer_phone: string; customer_email: string | null;
  shipping_address: string; shipping_area: string | null; shipping_district: string; source: string; created_via: string;
  promotion_id: string | null; conversation_id: string | null; payment_status: string; fulfillment_status: string; kept_amount: number;
};

// Load (and lock) an order with everything the state machine needs.
export async function loadState(tx: Pick<Tx, 'query'>, id: string, lock = true): Promise<{ row: OrderRow; state: OrderState }> {
  const row = (await tx.query<OrderRow>(`SELECT * FROM orders WHERE id = $1 AND deleted_at IS NULL ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0];
  if (!row) throw notFound('No such order');
  // Locked to be changed: the order as it stands is kept, so this step can be reverted (steps.ts).
  if (lock) await beginStep(tx, id);
  const items = (await tx.query<OrderState['items'][number]>('SELECT id, quantity, unit_price, returned_quantity, variant_id, dropped_quantity FROM order_items WHERE order_id = $1 ORDER BY position', [id])).rows;
  const parcels = (await tx.query<{ id: string; status: ParcelRow['status'] }>('SELECT id, status FROM fulfillments WHERE order_id = $1 ORDER BY created_at', [id])).rows;
  const pitems = (await tx.query<{ fulfillment_id: string; order_item_id: string; quantity: number }>(
    'SELECT fi.fulfillment_id, fi.order_item_id, fi.quantity FROM fulfillment_items fi JOIN fulfillments f ON f.id = fi.fulfillment_id WHERE f.order_id = $1', [id])).rows;
  const txns = (await tx.query<{ kind: 'payment' | 'refund'; amount: number }>('SELECT kind, amount FROM order_transactions WHERE order_id = $1', [id])).rows;
  return {
    row,
    state: {
      status: row.status, order_type: row.order_type, production_status: row.production_status, payment_method: row.payment_method,
      on_hold: row.on_hold, total: Number(row.total), items, kept_amount: Number(row.kept_amount ?? 0),
      parcels: parcels.map((p) => ({ ...p, items: pitems.filter((x) => x.fulfillment_id === p.id) })), txns,
    },
  };
}

// Recompute and store everything derived. Called after every change.
export async function refresh(tx: Pick<Tx, 'query'>, id: string, emit?: Emit, actor?: Actor) {
  const { row, state } = await loadState(tx, id, false);
  const d = derive(state);
  await tx.query(`UPDATE orders SET status = $2, payment_status = $3, fulfillment_status = $4, return_status = $5, paid_total = $6, refunded_total = $7,
    completed_at = CASE WHEN $2 = 'completed' AND completed_at IS NULL THEN now() ELSE completed_at END, updated_at = now() WHERE id = $1`,
  [id, d.status, d.payment_status, d.fulfillment_status, d.return_status, d.paid_total, d.refunded_total]);
  for (const [itemId, p] of d.items) {
    await tx.query('UPDATE order_items SET fulfilled_quantity = $2, shipped_quantity = $3, delivered_quantity = $4 WHERE id = $1',
      [itemId, p.fulfilled_quantity, p.shipped_quantity, p.delivered_quantity]);
  }
  if (d.auto_completed && row.status !== 'completed') await addEvent(tx, id, 'completed', { automatic: true }, actor ?? { id: null, name: 'system' });
  emit?.('order.updated', { order_id: id });
  return d;
}

// ---------------------------------------------------------------- creating orders

export type BillingInput = { name?: string | null; phone?: string | null; address: string; area?: string | null; district: string };

// A billing address as the orders table keeps it: null clears it (billed to the delivery address).
function billingColumns(b: BillingInput | null) {
  if (!b) return { billing_same_as_shipping: true, billing_name: null, billing_phone: null, billing_address: null, billing_area: null, billing_district: null };
  const district = canonicalDistrict(b.district);
  if (!district) throw badRequest('invalid_district', 'Choose the billing district');
  if (b.address.trim().length < 3) throw badRequest('invalid_address', 'Enter the billing address');
  const phone = b.phone ? normalizePhone(b.phone) : null;
  if (b.phone && !phone) throw badRequest('invalid_phone', 'Enter a valid Bangladeshi mobile number for billing');
  return { billing_same_as_shipping: false, billing_name: b.name?.trim() || null, billing_phone: phone, billing_address: b.address.trim(), billing_area: b.area?.trim() || null, billing_district: district };
}
const setBilling = (tx: Pick<Tx, 'query'>, id: string, b: BillingInput | null) => {
  const c = billingColumns(b);
  return tx.query(`UPDATE orders SET billing_same_as_shipping = $2, billing_name = $3, billing_phone = $4, billing_address = $5, billing_area = $6, billing_district = $7 WHERE id = $1`,
    [id, c.billing_same_as_shipping, c.billing_name, c.billing_phone, c.billing_address, c.billing_area, c.billing_district]);
};

// The optional second number: a valid mobile, and not the main number again (then it's simply dropped).
function altPhone(v: string | null | undefined, main: string | null) {
  if (!v?.trim()) return null;
  const p = normalizePhone(v);
  if (!p) throw badRequest('invalid_alt_phone', 'The alternative number is not a valid Bangladeshi mobile number');
  return p === main ? null : p;
}

export type NewOrderItem = { variant_id?: string | null; quantity: number; unit_price?: number; title?: string; variant_title?: string | null };
export type NewOrder = {
  status: 'draft' | 'pending' | 'confirmed';
  source: OrderRow['source'];
  created_via: 'customer' | 'staff' | 'ai';
  order_type?: OrderType;
  customer: { name: string; phone: string; email?: string | null; alt_phone?: string | null };
  shipping: { address: string; area?: string | null; district: string };
  // Where to bill, when not the delivery address (left out or null: bill the delivery address).
  billing?: BillingInput | null;
  customer_note?: string | null;
  payment_method?: string;
  items: NewOrderItem[];
  // Staff may set the delivery charge and a discount by hand; otherwise the zone and the promo code decide.
  shipping_total?: number;
  discount_total?: number;
  promo_code?: string | null;
  production_cost?: number;
  conversation_id?: string | null;
  replaces_order_id?: string | null;
  delivery_timing?: DeliveryTiming | null; delivery_date?: string | null;
  // Money taken up front (bKash advance on a COD order, cash at the counter).
  advance?: { amount: number; method: string; reference?: string | null } | null;
  // Website orders only: published products, and a blocked customer is refused.
  storefront?: boolean;
  expires_at?: Date | null;
  metadata?: Record<string, unknown>;
};

type VariantForOrder = { id: string; product_id: string; title: string; product_title: string; sku: string | null; price: number; compare_at_price: number | null;
  thumbnail: string | null; status: string; is_made_to_order: boolean; deleted: boolean };

export async function priceOrder(tx: Pick<Tx, 'query'>, input: Pick<NewOrder, 'items' | 'shipping' | 'shipping_total' | 'discount_total' | 'promo_code' | 'storefront' | 'order_type'>, customerId: string | null) {
  const lines: { variant: VariantForOrder | null; quantity: number; unit_price: number; title: string; variant_title: string | null; compare_at_price: number | null; sku: string | null; thumbnail: string | null; product_id: string | null }[] = [];
  for (const it of input.items) {
    if (!Number.isInteger(it.quantity) || it.quantity <= 0 || it.quantity > 1000) throw badRequest('invalid_quantity', 'Quantities must be whole numbers from 1 to 1000');
    if (!it.variant_id) {
      // A custom (free-form) line: staff only, priced by hand.
      if (input.storefront) throw badRequest('invalid_item');
      if (!it.title || it.unit_price === undefined) throw badRequest('invalid_item', 'A custom item needs a title and a price');
      lines.push({ variant: null, quantity: it.quantity, unit_price: it.unit_price, title: it.title, variant_title: it.variant_title ?? null, compare_at_price: null, sku: null, thumbnail: null, product_id: null });
      continue;
    }
    const v = (await tx.query<VariantForOrder>(`SELECT v.id, v.product_id, v.title, p.title AS product_title, v.sku, v.price, v.compare_at_price,
        COALESCE(v.image_url, p.thumbnail) AS thumbnail, p.status, p.is_made_to_order, (v.deleted_at IS NOT NULL OR p.deleted_at IS NOT NULL) AS deleted
      FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = $1`, [it.variant_id])).rows[0];
    if (!v || v.deleted || (input.storefront && v.status !== 'published')) throw badRequest('unknown_variant', 'A product in the order is no longer available');
    const unit = input.storefront || it.unit_price === undefined ? v.price : it.unit_price;
    lines.push({ variant: v, quantity: it.quantity, unit_price: unit, title: v.product_title, variant_title: v.title === 'Default' ? null : v.title,
      compare_at_price: v.compare_at_price, sku: v.sku, thumbnail: v.thumbnail, product_id: v.product_id });
  }
  if (!lines.length) throw badRequest('no_items', 'The order has no items');
  const subtotal = Math.round(lines.reduce((s, l) => s + l.unit_price * l.quantity, 0) * 100) / 100;
  const qty = lines.reduce((s, l) => s + l.quantity, 0);
  const zone = zoneFor(await zones(tx), input.shipping.district);
  const shipping = input.shipping_total ?? deliveryFee(zone, qty, subtotal);
  let discount = input.discount_total ?? 0;
  let promotion: { id: string; code: string } | null = null;
  if (input.promo_code) {
    const p = await applyPromo(tx, input.promo_code, subtotal, shipping, customerId);
    discount += p.discount;
    promotion = { id: p.promotion.id, code: p.promotion.code };
  }
  discount = Math.min(discount, subtotal + shipping);
  const total = Math.round((subtotal + shipping - discount) * 100) / 100;
  // Unless staff chose: a made-to-order product makes it a pre-order; custom pieces alone a custom order; custom
  // pieces with ready-stock products a mixed order; otherwise ready stock.
  const custom = lines.some((l) => !l.variant), ready = lines.some((l) => l.variant);
  const order_type: OrderType = input.order_type
    ?? (lines.some((l) => l.variant?.is_made_to_order) ? 'pre_order' : custom && ready ? 'mixed' : custom ? 'custom' : 'ready_stock');
  return { lines, subtotal, shipping_total: shipping, discount_total: discount, total, promotion, zone, order_type };
}

export async function createOrder(tx: Tx, input: NewOrder, actor: Actor, emit: Emit) {
  const phone = normalizePhone(input.customer.phone);
  if (!phone) throw badRequest('invalid_phone', 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX)');
  const alt = altPhone(input.customer.alt_phone, phone);
  const district = canonicalDistrict(input.shipping.district);
  if (!district) throw badRequest('invalid_district', 'Choose a district');
  if (input.shipping.address.trim().length < 3) throw badRequest('invalid_address', 'Enter the delivery address');
  const customerId = await findOrCreateCustomer(tx, { phone, name: input.customer.name, email: input.customer.email });
  if (input.storefront && customerId) {
    const b = (await tx.query<{ is_blocked: boolean }>('SELECT is_blocked FROM customers WHERE id = $1', [customerId])).rows[0];
    if (b?.is_blocked) throw forbidden('We can\'t take orders for this number online. Please call us.');
  }
  const priced = await priceOrder(tx, { ...input, shipping: { ...input.shipping, district } }, customerId);
  const id = newId('order');
  noStep(tx, id); // being made: there's no "before" to go back to (cancel or delete it instead)
  const placed = input.status !== 'draft';
  const r = await tx.query<{ display_id: number }>(`INSERT INTO orders (id, status, order_type, source, created_via, conversation_id, customer_id, customer_name, customer_phone,
      customer_email, shipping_address, shipping_area, shipping_district, customer_note, payment_method, subtotal, discount_total, shipping_total, total,
      promo_code, promotion_id, production_cost, replaces_order_id, placed_at, confirmed_at, expires_at, created_by, metadata)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23,
      ${placed ? 'now()' : 'NULL'}, ${input.status === 'confirmed' ? 'now()' : 'NULL'}, $24, $25, $26) RETURNING display_id`,
  [id, input.status, priced.order_type, input.source, input.created_via, input.conversation_id ?? null, customerId, input.customer.name.trim(), phone,
    input.customer.email?.trim().toLowerCase() || null, input.shipping.address.trim(), input.shipping.area?.trim() || null, district,
    input.customer_note?.trim() || null, input.payment_method ?? 'cod', priced.subtotal, priced.discount_total, priced.shipping_total, priced.total,
    priced.promotion?.code ?? null, priced.promotion?.id ?? null, input.production_cost ?? 0, input.replaces_order_id ?? null,
    input.expires_at ?? null, actor.id, JSON.stringify(input.metadata ?? {})]);
  let unallocated = 0;
  for (const [i, l] of priced.lines.entries()) {
    const itemId = newId('orderItem');
    await tx.query(`INSERT INTO order_items (id, order_id, variant_id, product_id, title, variant_title, sku, thumbnail, quantity, unit_price, compare_at_price, position)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [itemId, id, l.variant?.id ?? null, l.product_id, l.title, l.variant_title, l.sku, l.thumbnail, l.quantity, l.unit_price, l.compare_at_price, i]);
    // Only ready-stock lines hold stock; pre-orders and custom items are made, not taken off the shelf.
    if (holdsStock(priced.order_type) && l.variant) {
      if (!(await holdLine(tx, { order_item_id: itemId, order_id: id, variant_id: l.variant.id, quantity: l.quantity }, !!input.storefront))) unallocated++;
    }
  }
  // An order with lines the shelf can't cover waits in "to confirm", even when staff took it as confirmed.
  const status = unallocated && input.status === 'confirmed' ? 'pending' : input.status;
  if (status !== input.status) await tx.query(`UPDATE orders SET status = 'pending', confirmed_at = NULL WHERE id = $1`, [id]);
  if (placed && priced.promotion) await tx.query('UPDATE promotions SET used_count = used_count + 1 WHERE id = $1', [priced.promotion.id]);
  if (input.advance && input.advance.amount > 0) {
    if (input.advance.amount > priced.total) throw badRequest('advance_too_large', 'The advance is more than the order total');
    await tx.query(`INSERT INTO order_transactions (id, order_id, kind, amount, method, reference, note, actor_id) VALUES ($1, $2, 'payment', $3, $4, $5, 'Advance', $6)`,
      [newId('transaction'), id, input.advance.amount, input.advance.method, input.advance.reference || null, actor.id]);
  }
  if (input.billing) await setBilling(tx, id, input.billing);
  if (input.delivery_timing) {
    const c = timingColumns(input.delivery_timing, input.delivery_date);
    await tx.query('UPDATE orders SET delivery_timing = $2, delivery_date = $3 WHERE id = $1', [id, c.delivery_timing, c.delivery_date]);
  }
  if (alt) {
    await tx.query('UPDATE orders SET customer_alt_phone = $2 WHERE id = $1', [id, alt]);
    if (customerId) await tx.query('UPDATE customers SET alt_phone = COALESCE(alt_phone, $2) WHERE id = $1', [customerId, alt]);
  }
  if (placed) await rememberOrderAddresses(tx, id);
  if (input.replaces_order_id) await tx.query('UPDATE orders SET replaced_by_order_id = $2 WHERE id = $1', [input.replaces_order_id, id]);
  if (input.conversation_id) await tx.query(`UPDATE conversations SET customer_id = COALESCE(customer_id, $2), stage = CASE WHEN $3 THEN 'ordered' ELSE stage END,
    updated_at = now() WHERE id = $1`, [input.conversation_id, customerId, placed]);
  await addEvent(tx, id, 'created', { status, source: input.source, via: input.created_via, total: priced.total, ...(unallocated ? { unallocated } : {}) }, actor);
  await refresh(tx, id);
  if (placed) emit('order.placed', { order_id: id });
  return { id, display_id: r.rows[0].display_id, total: priced.total };
}

// ---------------------------------------------------------------- stock allocation

// Hold stock for a new line. Returns false when the line is left unallocated (stock short, nothing reserved).
// Website orders (and the AI, which sells under the same rules) may only do that for products with backorder on;
// for any other product a shortage refuses the order. Staff orders always may: they are taken knowingly.
async function holdLine(tx: Tx, l: { order_item_id: string; order_id: string; variant_id: string; quantity: number }, storefront: boolean) {
  const { result, variant: v } = await tryReserve(tx, l);
  if (result !== 'short') return true;
  if (storefront && v && !v.allow_backorder && !v.is_made_to_order) {
    const available = Math.max(0, v.stock_on_hand - v.stock_reserved);
    throw conflict('out_of_stock', `Only ${available} left of ${v.title}`, { variant_id: l.variant_id, available, requested: l.quantity });
  }
  await tx.query('UPDATE order_items SET allocated = false WHERE id = $1', [l.order_item_id]);
  return false;
}

// Reserve stock for every unallocated line that the shelf can now cover. Returns how many lines were allocated and
// the titles of those still short.
async function allocateLines(tx: Tx, id: string) {
  const lines = (await tx.query<{ id: string; variant_id: string | null; quantity: number; title: string; variant_title: string | null }>(
    `SELECT id, variant_id, quantity, title, variant_title FROM order_items WHERE order_id = $1 AND NOT allocated ORDER BY position`, [id])).rows;
  let allocated = 0;
  const short: string[] = [];
  for (const l of lines) {
    const ok = !l.variant_id || (await tryReserve(tx, { order_item_id: l.id, order_id: id, variant_id: l.variant_id, quantity: l.quantity })).result !== 'short';
    if (ok) { await tx.query('UPDATE order_items SET allocated = true WHERE id = $1', [l.id]); allocated++; }
    else short.push(l.variant_title ? `${l.title} (${l.variant_title})` : l.title);
  }
  return { allocated, short };
}

// The "Allocate stock" action: take the stock that has come in for this order's unallocated lines.
export async function allocateOrder(tx: Tx, id: string, actor: Actor, emit: Emit) {
  const { row } = await loadState(tx, id);
  if (!['draft', 'pending', 'confirmed'].includes(row.status)) throw conflict('not_open', 'Only an open order can take stock');
  const { allocated, short } = await allocateLines(tx, id);
  if (!allocated && short.length) throw conflict('still_short', `Still not in stock: ${short.join(', ')}`, { short });
  if (allocated) await addEvent(tx, id, 'allocated', { lines: allocated }, actor);
  await refresh(tx, id, emit, actor);
  return { allocated, short };
}

// ---------------------------------------------------------------- the order's own transitions

export async function placeOrder(tx: Tx, id: string, actor: Actor, emit: Emit, opts: { confirm?: boolean } = {}) {
  const { row, state } = await loadState(tx, id);
  refuse(guard(state, 'place'));
  // Placed and confirmed in one go only when every line has its stock; otherwise it waits in "to confirm".
  if (opts.confirm && (await allocateLines(tx, id)).short.length) opts = { ...opts, confirm: false };
  await tx.query(`UPDATE orders SET status = $2, placed_at = now(), confirmed_at = CASE WHEN $2 = 'confirmed' THEN now() END, expires_at = NULL WHERE id = $1`,
    [id, opts.confirm ? 'confirmed' : 'pending']);
  if (row.promotion_id) await tx.query('UPDATE promotions SET used_count = used_count + 1 WHERE id = $1', [row.promotion_id]);
  if (row.conversation_id) await tx.query(`UPDATE conversations SET stage = 'ordered', substage = 'confirmed' WHERE id = $1`, [row.conversation_id]);
  await rememberOrderAddresses(tx, id);
  await addEvent(tx, id, 'placed', {}, actor);
  await refresh(tx, id, emit, actor);
  emit('order.placed', { order_id: id });
  if (opts.confirm) emit('order.confirmed', { order_id: id });
}

export async function confirmOrder(tx: Tx, id: string, actor: Actor, emit: Emit) {
  const { state } = await loadState(tx, id);
  refuse(guard(state, 'confirm'));
  // Confirming takes the stock: allocate what can be, and refuse while anything is still not on the shelf.
  const { allocated, short } = await allocateLines(tx, id);
  if (allocated) await addEvent(tx, id, 'allocated', { lines: allocated }, actor);
  if (short.length) throw conflict('unallocated', `Not in stock yet: ${short.join(', ')}. Allocate it when the stock comes in.`, { short });
  await tx.query(`UPDATE orders SET status = 'confirmed', confirmed_at = now() WHERE id = $1`, [id]);
  await addEvent(tx, id, 'confirmed', {}, actor);
  await refresh(tx, id, emit, actor);
  emit('order.confirmed', { order_id: id });
}

// Cancelling an order that holds money needs the refund recorded with it, or a promise to refund later.
export async function cancelOrder(tx: Tx, id: string, input: { reason?: string | null; refund_amount?: number; refund_method?: string; refund_later?: boolean; flag_note?: string | null }, actor: Actor, emit: Emit) {
  const { state } = await loadState(tx, id);
  refuse(guard(state, 'cancel'));
  const held = refundable(state);
  const refund = input.refund_amount ?? 0;
  if (refund > held) throw conflict('over_refund', `Only ৳${held} can be refunded`);
  if (held - refund > 0 && !input.refund_later) throw conflict('refund_required', `This order holds ৳${held}. Record the refund, or tick "refund later".`, { refundable: held });
  if (refund > 0) await insertTxn(tx, id, 'refund', refund, input.refund_method ?? 'bkash', null, 'Refund on cancellation', actor);
  await releaseOrder(tx, id);
  // A parcel booked with a courier stays booked there (no courier lets us cancel it from here): said on the timeline.
  const booked = (await tx.query<{ courier: string; consignment_id: string }>(
    `SELECT courier, consignment_id FROM fulfillments WHERE order_id = $1 AND status = 'packed' AND consignment_id IS NOT NULL`, [id])).rows;
  await tx.query(`UPDATE fulfillments SET status = 'cancelled', cancelled_at = now() WHERE order_id = $1 AND status = 'packed'`, [id]);
  await tx.query(`UPDATE orders SET status = 'cancelled', cancelled_at = now(), cancel_reason = $2, on_hold = false, expires_at = NULL WHERE id = $1`, [id, input.reason ?? null]);
  // Its open flags end with it (logged, so Issues → Resolved says how).
  const flags = (await tx.query<{ id: string }>(`SELECT id FROM order_flags WHERE order_id = $1 AND status = 'open'`, [id])).rows;
  for (const f of flags) await resolveFlag(tx, f.id, true, input.flag_note ?? `Cancelled${input.reason?.trim() ? `: ${input.reason.trim()}` : ''}`, actor, emit);
  await addEvent(tx, id, 'cancelled', { reason: input.reason ?? null, refund, ...(booked.length ? { booking_left: booked } : {}) }, actor);
  await refresh(tx, id, emit, actor);
  emit('order.cancelled', { order_id: id });
}

export async function completeOrder(tx: Tx, id: string, actor: Actor, emit: Emit) {
  const { state } = await loadState(tx, id);
  refuse(guard(state, 'complete'));
  await tx.query(`UPDATE orders SET status = 'completed', completed_at = now() WHERE id = $1`, [id]);
  await addEvent(tx, id, 'completed', { outstanding: outstanding(state) }, actor);
  await refresh(tx, id, emit, actor);
}

export async function setHold(tx: Tx, id: string, hold: boolean, reason: string | null, actor: Actor, emit: Emit) {
  if (hold && !reason?.trim()) throw badRequest('reason_required', 'Say why it\'s on hold');
  const { state } = await loadState(tx, id);
  refuse(guard(state, hold ? 'hold' : 'release_hold'));
  await tx.query('UPDATE orders SET on_hold = $2, hold_reason = $3 WHERE id = $1', [id, hold, hold ? reason : null]);
  await addEvent(tx, id, hold ? 'held' : 'released', { reason }, actor);
  await refresh(tx, id, emit, actor);
}

export async function setProduction(tx: Tx, id: string, to: 'in_production' | 'ready', input: { production_cost?: number; production_freight?: number }, actor: Actor, emit: Emit) {
  const { state } = await loadState(tx, id);
  refuse(guard(state, to === 'ready' ? 'production_ready' : 'start_production'));
  await tx.query(`UPDATE orders SET production_status = $2, production_cost = COALESCE($3, production_cost), production_freight = COALESCE($4, production_freight) WHERE id = $1`,
    [id, to, input.production_cost ?? null, input.production_freight ?? null]);
  await addEvent(tx, id, to === 'ready' ? 'production_ready' : 'production_started', input, actor);
  await refresh(tx, id, emit, actor);
}

// Put new lines in place of the old ones: the old stock goes back, the new lines take theirs (as the kind says), and a
// confirmed order with a line the shelf can't cover goes back to "to confirm".
async function replaceLines(tx: Tx, id: string, row: OrderRow, lines: Awaited<ReturnType<typeof priceOrder>>['lines'], kind: OrderType) {
  // A replacement order's lines name what they replace: kept through the edit (the same product, or the only one).
  const links = (await tx.query<{ variant_id: string | null; title: string; replaces_item_id: string }>(
    'SELECT variant_id, title, replaces_item_id FROM order_items WHERE order_id = $1 AND replaces_item_id IS NOT NULL ORDER BY position', [id])).rows;
  const linkFor = (l: { variant: { id: string } | null; title: string }, k: number) => {
    const i = links.findIndex((x) => (l.variant ? x.variant_id === l.variant.id : !x.variant_id && x.title === l.title));
    if (i >= 0) return links.splice(i, 1)[0].replaces_item_id;
    return links.length === 1 && lines.length === 1 && k === 0 ? links.splice(0, 1)[0].replaces_item_id : null;
  };
  const keep = lines.map((l, k) => linkFor(l, k));
  await releaseOrder(tx, id);
  await tx.query('DELETE FROM order_items WHERE order_id = $1', [id]);
  let unallocated = 0;
  for (const [i, l] of lines.entries()) {
    const itemId = newId('orderItem');
    await tx.query(`INSERT INTO order_items (id, order_id, variant_id, product_id, title, variant_title, sku, thumbnail, quantity, unit_price, compare_at_price, position)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [itemId, id, l.variant?.id ?? null, l.product_id, l.title, l.variant_title, l.sku, l.thumbnail, l.quantity, l.unit_price, l.compare_at_price, i]);
    if (keep[i]) await tx.query('UPDATE order_items SET replaces_item_id = $2 WHERE id = $1', [itemId, keep[i]]);
    if (holdsStock(kind) && l.variant
      && !(await holdLine(tx, { order_item_id: itemId, order_id: id, variant_id: l.variant.id, quantity: l.quantity }, false))) unallocated++;
  }
  if (unallocated && row.status === 'confirmed') await tx.query(`UPDATE orders SET status = 'pending', confirmed_at = NULL WHERE id = $1`, [id]);
  return unallocated;
}

// A delivered order's items, corrected: the lines recorded as sold go back on the shelf (they never left), the corrected
// lines leave it (they did), and the corrected lines ride in the delivered parcel, delivered.
async function correctLines(tx: Tx, id: string, row: OrderRow, lines: Awaited<ReturnType<typeof priceOrder>>['lines'], actor: Actor) {
  const shelf = holdsStock(row.order_type);
  const old = (await tx.query<{ id: string; variant_id: string | null; quantity: number }>('SELECT id, variant_id, quantity FROM order_items WHERE order_id = $1', [id])).rows;
  const parcel = (await tx.query<{ id: string }>(`SELECT id FROM fulfillments WHERE order_id = $1 AND status = 'delivered' ORDER BY delivered_at DESC NULLS LAST LIMIT 1`, [id])).rows[0];
  if (shelf) {
    for (const l of old) {
      if (l.variant_id) await moveStock(tx, { variant_id: l.variant_id, delta: l.quantity, reason: 'sale_reversed', ref_type: 'order_item', ref_id: l.id, note: 'Order corrected', actor_id: actor.id });
    }
  }
  await tx.query('DELETE FROM fulfillment_items WHERE fulfillment_id IN (SELECT id FROM fulfillments WHERE order_id = $1)', [id]);
  await tx.query('DELETE FROM order_items WHERE order_id = $1', [id]);
  for (const [i, l] of lines.entries()) {
    const itemId = newId('orderItem');
    await tx.query(`INSERT INTO order_items (id, order_id, variant_id, product_id, title, variant_title, sku, thumbnail, quantity, unit_price, compare_at_price, position)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [itemId, id, l.variant?.id ?? null, l.product_id, l.title, l.variant_title, l.sku, l.thumbnail, l.quantity, l.unit_price, l.compare_at_price, i]);
    await tx.query('INSERT INTO fulfillment_items (fulfillment_id, order_item_id, quantity) VALUES ($1, $2, $3)', [parcel.id, itemId, l.quantity]);
    if (shelf && l.variant) await moveStock(tx, { variant_id: l.variant.id, delta: -l.quantity, reason: 'sale', ref_type: 'order_item', ref_id: itemId, note: 'Order corrected', actor_id: actor.id });
  }
}

// What a set of items makes, when staff haven't chosen: a made-to-order product, a pre-order; custom pieces alone, a
// custom order; custom pieces with products, mixed; otherwise ready stock. (As priceOrder decides it.)
async function kindOfItems(tx: Pick<Tx, 'query'>, items: NewOrderItem[]): Promise<OrderType> {
  const ids = items.map((i) => i.variant_id).filter((v): v is string => !!v);
  const made = ids.length ? (await tx.query<{ m: boolean | null }>(
    'SELECT bool_or(p.is_made_to_order) AS m FROM variants v JOIN products p ON p.id = v.product_id WHERE v.id = ANY($1)', [ids])).rows[0]?.m : false;
  const custom = items.some((i) => !i.variant_id), ready = ids.length > 0;
  return made ? 'pre_order' : custom && ready ? 'mixed' : custom ? 'custom' : 'ready_stock';
}

export type OrderUpdate = {
  source?: string;
  order_type?: OrderType | null; // left out or null: what the items make
  customer: { name: string; phone: string; email?: string | null; alt_phone?: string | null };
  shipping: { address: string; area?: string | null; district: string };
  billing?: BillingInput | null; // null: billed to the delivery address; left out: unchanged
  customer_note?: string | null;
  items: NewOrderItem[];
  shipping_total?: number; // left out: the district's zone charge
  discount_total?: number; // left out: unchanged
  delivery_timing?: DeliveryTiming | null; delivery_date?: string | null; // left out: unchanged
};

// Edit an order as a whole (the Edit order window): what's sent is the order as it should be, and only what actually
// changed is written and logged, in one timeline entry. Items, the kind and the charges move the total, so they're open
// until the order is packed (unpack it to change them after), and again once it's delivered, as a correction (we
// entered the wrong item: the stock moves to match what was really sent; payments stay as recorded). The customer,
// addresses, note and channel stay editable on any order but a cancelled one. Returns the changed fields.
export async function updateOrder(tx: Tx, id: string, b: OrderUpdate, actor: Actor, emit: Emit) {
  const { row, state } = await loadState(tx, id);
  refuse(guard(state, 'edit_contact'));
  const was = row as OrderRow & Record<string, unknown>;
  const phone = normalizePhone(b.customer.phone);
  if (!phone) throw badRequest('invalid_phone', 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX)');
  const district = canonicalDistrict(b.shipping.district);
  if (!district) throw badRequest('invalid_district', 'Choose a district');
  if (b.shipping.address.trim().length < 3) throw badRequest('invalid_address', 'Enter the delivery address');
  if (!b.customer.name.trim()) throw badRequest('invalid_name', 'Enter the customer\'s name');

  // ---- the customer, the addresses, the note, the channel
  const want: Record<string, unknown> = {
    customer_name: b.customer.name.trim(), customer_phone: phone, customer_alt_phone: altPhone(b.customer.alt_phone, phone),
    shipping_address: b.shipping.address.trim(), shipping_area: b.shipping.area?.trim() || null, shipping_district: district,
    customer_note: b.customer_note?.trim() || null,
  };
  if (b.customer.email !== undefined) want.customer_email = b.customer.email?.trim().toLowerCase() || null;
  if (b.source !== undefined) want.source = b.source;
  if (b.delivery_timing !== undefined) Object.assign(want, timingColumns(b.delivery_timing, b.delivery_date));
  const fields = Object.keys(want).filter((k) => (was[k] ?? null) !== want[k]);
  let billingChanged = false;
  if (b.billing !== undefined) {
    const next = billingColumns(b.billing) as Record<string, unknown>;
    billingChanged = Object.keys(next).some((k) => (was[k] ?? null) !== next[k]);
  }

  // ---- the items, the kind and the money
  const current = (await tx.query<{ variant_id: string | null; title: string; variant_title: string | null; quantity: number; unit_price: number }>(
    'SELECT variant_id, title, variant_title, quantity, unit_price FROM order_items WHERE order_id = $1 ORDER BY position', [id])).rows;
  const line = (l: { variant_id?: string | null; title?: string; quantity: number; unit_price?: number }) =>
    JSON.stringify([l.variant_id ?? null, l.variant_id ? null : (l.title ?? '').trim(), l.quantity, l.unit_price === undefined ? null : Number(l.unit_price)]);
  const itemsChanged = current.length !== b.items.length || current.some((l, i) => line(l) !== line(b.items[i]));
  // The kind: as chosen; else, when the items changed (or it was a pre-order and isn't now), what the items make; else as
  // it was (a product made to order since, or no longer, doesn't change an order nobody touched the items of).
  const kind = b.order_type ?? (itemsChanged || row.order_type === 'pre_order' ? await kindOfItems(tx, b.items) : row.order_type);
  const relined = itemsChanged || kind !== row.order_type;
  const priced = relined ? await priceOrder(tx, { items: b.items, shipping: { address: b.shipping.address, district }, order_type: kind }, row.customer_id) : null;
  const subtotal = priced ? priced.subtotal : Number(row.subtotal);
  const qty = priced ? priced.lines.reduce((s, l) => s + l.quantity, 0) : current.reduce((s, l) => s + l.quantity, 0);
  const shipping = b.shipping_total ?? deliveryFee(zoneFor(await zones(tx), district), qty, subtotal);
  const discount = Math.min(b.discount_total ?? Number(row.discount_total), subtotal + shipping);
  const total = Math.round((subtotal + shipping - discount) * 100) / 100;
  const money: string[] = [];
  if (itemsChanged) money.push('items');
  if (kind !== row.order_type) money.push('order_type');
  if (shipping !== Number(row.shipping_total)) money.push('shipping_total');
  if (discount !== Number(row.discount_total)) money.push('discount_total');
  // Before it's packed: a plain edit. Delivered: a correction (not the kind: what was made or taken stays as it was).
  const correcting = money.length > 0 && !!guard(state, 'edit_items');
  if (correcting) {
    refuse(guard(state, 'correct_items'));
    if (kind !== row.order_type) throw conflict('items_locked', 'The kind can\'t change once it\'s delivered');
    const open = (await tx.query('SELECT 1 FROM order_returns WHERE order_id = $1 AND status = \'requested\' LIMIT 1', [id])).rows[0];
    if (open) throw conflict('items_locked', 'A return is open on this order: finish it first');
  }

  const edited = [...fields, ...(billingChanged ? ['billing'] : []), ...money];
  if (!edited.length) return edited;

  if (fields.length) await tx.query(`UPDATE orders SET ${fields.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...fields.map((c) => want[c])]);
  if (billingChanged) await setBilling(tx, id, b.billing!);
  if (priced && correcting) await correctLines(tx, id, row, priced.lines, actor);
  else if (priced) {
    await replaceLines(tx, id, row, priced.lines, kind);
    // No longer made to order: nothing to produce.
    await tx.query('UPDATE orders SET order_type = $2, production_status = CASE WHEN $3 THEN production_status END WHERE id = $1', [id, kind, isProductionType(kind)]);
  }
  if (money.length) await tx.query('UPDATE orders SET subtotal = $2, shipping_total = $3, discount_total = $4, total = $5 WHERE id = $1', [id, subtotal, shipping, discount, total]);
  // A new number is a different customer (found or made); their address book starts from this order.
  if (phone !== row.customer_phone) {
    const cid = await findOrCreateCustomer(tx, { phone, name: want.customer_name as string });
    await tx.query('UPDATE orders SET customer_id = $2 WHERE id = $1', [id, cid]);
    if (row.status !== 'draft') await rememberOrderAddresses(tx, id);
  }
  await addEvent(tx, id, 'edited', { fields: edited, ...(total !== Number(row.total) ? { total_from: Number(row.total), total_to: total } : {}) }, actor);
  await refresh(tx, id, emit, actor);
  return edited;
}

// ---------------------------------------------------------------- when they want it

export type DeliveryTiming = 'early' | 'later' | 'on_date';
// When the customer wants it delivered: early, later (optionally not before a day), on a set day, or as usual (null).
function timingColumns(timing: DeliveryTiming | null | undefined, date: string | null | undefined) {
  if (!timing) return { delivery_timing: null, delivery_date: null };
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest('invalid_date', 'Choose a day');
  if (timing === 'on_date' && !date) throw badRequest('date_required', 'Choose the day to deliver');
  return { delivery_timing: timing, delivery_date: timing === 'early' ? null : date || null };
}
export async function setDeliveryTiming(tx: Tx, id: string, b: { timing: DeliveryTiming | null; date?: string | null }, actor: Actor, emit: Emit) {
  const { row } = await loadState(tx, id);
  if (row.status === 'cancelled' || row.status === 'completed') throw conflict('not_open', `The order is ${row.status}`);
  const c = timingColumns(b.timing, b.date);
  await tx.query('UPDATE orders SET delivery_timing = $2, delivery_date = $3 WHERE id = $1', [id, c.delivery_timing, c.delivery_date]);
  await addEvent(tx, id, 'delivery_timing', { timing: c.delivery_timing, date: c.delivery_date }, actor);
  await refresh(tx, id, emit, actor);
}

// ---------------------------------------------------------------- money

async function insertTxn(tx: Pick<Tx, 'query'>, orderId: string, kind: 'payment' | 'refund', amount: number, method: string, reference: string | null, note: string | null, actor: Actor) {
  try {
    await tx.query(`INSERT INTO order_transactions (id, order_id, kind, amount, method, reference, note, actor_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [newId('transaction'), orderId, kind, amount, method, reference, note, actor.id]);
  } catch (e) {
    if (/order_transactions_reference/.test(String((e as Error).message))) throw conflict('duplicate_reference', 'A transaction with this reference is already recorded');
    throw e;
  }
}

export async function recordPayment(tx: Tx, id: string, b: { amount: number; method: string; reference?: string | null; note?: string | null }, actor: Actor, emit: Emit) {
  const { state } = await loadState(tx, id);
  refuse(guard(state, 'record_payment'));
  if (!(b.amount > 0)) throw badRequest('invalid_amount', 'Enter an amount above zero');
  if (b.amount > outstanding(state)) throw conflict('over_payment', `Only ৳${outstanding(state)} is owed`);
  await insertTxn(tx, id, 'payment', b.amount, b.method, b.reference ?? null, b.note ?? null, actor);
  await addEvent(tx, id, 'payment', { amount: b.amount, method: b.method, reference: b.reference ?? null }, actor);
  await refresh(tx, id, emit, actor);
}

export async function recordRefund(tx: Tx, id: string, b: { amount: number; method: string; reference?: string | null; note?: string | null }, actor: Actor, emit: Emit) {
  const { state } = await loadState(tx, id);
  refuse(guard(state, 'record_refund'));
  if (!(b.amount > 0)) throw badRequest('invalid_amount', 'Enter an amount above zero');
  if (b.amount > refundable(state)) throw conflict('over_refund', `Only ৳${refundable(state)} can be refunded`);
  await insertTxn(tx, id, 'refund', b.amount, b.method, b.reference ?? null, b.note ?? null, actor);
  await addEvent(tx, id, 'refund', { amount: b.amount, method: b.method }, actor);
  await refresh(tx, id, emit, actor);
}

// ---------------------------------------------------------------- parcels

// What a courier charges us for one parcel to this district (Settings → Couriers → rates).
export async function courierRate(ctx: Ctx, courier: string, district: string) {
  const s = await ctx.settings.get('couriers');
  const r = s.rates[courier];
  if (!r) return 0;
  return district.toLowerCase() === 'dhaka' ? r.inside_dhaka : r.outside_dhaka;
}

export async function createParcel(tx: Tx, ctx: Ctx, id: string, b: { lines?: { order_item_id: string; quantity: number }[]; courier?: string; cod_amount?: number | null; courier_fee?: number; note?: string | null },
  actor: Actor, emit: Emit) {
  const { row, state } = await loadState(tx, id);
  refuse(guard(state, 'create_parcel'));
  const lines = b.lines?.length ? b.lines : allRemaining(state);
  const left = remainingToFulfil(state);
  const seen = new Set<string>();
  for (const l of lines) {
    if (!left.has(l.order_item_id)) throw badRequest('unknown_item', 'An item is not on this order');
    if (seen.has(l.order_item_id)) throw badRequest('duplicate_item');
    seen.add(l.order_item_id);
    if (!Number.isInteger(l.quantity) || l.quantity <= 0 || l.quantity > left.get(l.order_item_id)!) throw conflict('over_pack', 'More units than are left to pack');
  }
  // COD for this parcel: what is still owed, less what other parcels on the road will already collect. A parcel that
  // leaves items for later collects only for its own items (and the delivery charge, on the first), so a split
  // order's cash follows its goods (one refused, the other delivered, the right amount is collected).
  const others = (await tx.query<{ s: number }>(`SELECT COALESCE(sum(cod_amount), 0) AS s FROM fulfillments WHERE order_id = $1 AND status IN ('packed', 'shipped')`, [id])).rows[0].s;
  const due = row.payment_method === 'cod' || outstanding(state) > 0 ? Math.max(0, outstanding(state) - Number(others)) : 0;
  const after = [...left].map(([itemId, n]) => n - (lines.find((l) => l.order_item_id === itemId)?.quantity ?? 0));
  const partial = after.some((n) => n > 0);
  const firstOut = !state.parcels.some((p) => p.status !== 'cancelled' && p.status !== 'returned');
  const linesValue = lines.reduce((s, l) => s + Number(state.items.find((i) => i.id === l.order_item_id)?.unit_price ?? 0) * l.quantity, 0) + (firstOut ? Number(row.shipping_total) : 0);
  const cod = b.cod_amount ?? (partial ? Math.min(due, Math.round(linesValue * 100) / 100) : due);
  const courier = b.courier ?? 'manual';
  const fee = b.courier_fee ?? (courier === 'manual' ? 0 : await courierRate(ctx, courier, row.shipping_district));
  const pid = newId('fulfillment');
  await tx.query(`INSERT INTO fulfillments (id, order_id, status, courier, cod_amount, courier_fee, note, created_by) VALUES ($1, $2, 'packed', $3, $4, $5, $6, $7)`,
    [pid, id, courier, cod, fee, b.note ?? null, actor.id]);
  for (const l of lines) await tx.query('INSERT INTO fulfillment_items (fulfillment_id, order_item_id, quantity) VALUES ($1, $2, $3)', [pid, l.order_item_id, l.quantity]);
  await tx.query('UPDATE orders SET settled_at = NULL WHERE id = $1 AND settled_at IS NOT NULL', [id]); // going out again: not settled any more
  await addEvent(tx, id, 'packed', { parcel: pid, units: lines.reduce((s, l) => s + l.quantity, 0), cod_amount: cod }, actor);
  await refresh(tx, id, emit, actor);
  return pid;
}

async function loadParcel(tx: Pick<Tx, 'query'>, parcelId: string) {
  const p = (await tx.query<{ id: string; order_id: string; status: ParcelRow['status']; cod_amount: number | null; shipped_at: Date | null }>(
    'SELECT id, order_id, status, cod_amount, shipped_at FROM fulfillments WHERE id = $1 FOR UPDATE', [parcelId])).rows[0];
  if (!p) throw notFound('No such parcel');
  return p;
}

// What came back damaged: every unit (true), none (false / left out), or so many of each line.
export type Damaged = boolean | { order_item_id: string; quantity: number }[];
const damagedOf = (d: Damaged | undefined, lines: { order_item_id: string; quantity: number }[]) => new Map(lines.map((l) => [l.order_item_id,
  d === true ? l.quantity : Array.isArray(d) ? Math.min(l.quantity, Math.max(0, d.filter((x) => x.order_item_id === l.order_item_id).reduce((n, x) => n + x.quantity, 0))) : 0]));

// Units leave the shelf: the reservation turns into a sale movement (ready-stock lines only).
async function stockOut(tx: Tx, orderType: OrderType, parcelId: string, actor: Actor) {
  if (!holdsStock(orderType)) return;
  const items = (await tx.query<{ order_item_id: string; quantity: number; variant_id: string | null }>(
    `SELECT fi.order_item_id, fi.quantity, i.variant_id FROM fulfillment_items fi JOIN order_items i ON i.id = fi.order_item_id WHERE fi.fulfillment_id = $1`, [parcelId])).rows;
  for (const it of items) {
    if (!it.variant_id) continue;
    await release(tx, it.order_item_id, it.quantity);
    await moveStock(tx, { variant_id: it.variant_id, delta: -it.quantity, reason: 'sale', ref_type: 'order_item', ref_id: it.order_item_id, actor_id: actor.id });
  }
}

export async function parcelAction(tx: Tx, parcelId: string, action: ParcelAction,
  b: { then?: 'cancel' | 'resend'; reason?: string | null; tracking_code?: string | null; note?: string | null; by_courier?: boolean; damaged?: Damaged },
  actor: Actor, emit: Emit) {
  const p = await loadParcel(tx, parcelId);
  const { row, state } = await loadState(tx, p.order_id);
  const pr = state.parcels.find((x) => x.id === parcelId)!;
  refuse(parcelGuard(state, pr, action, !!b.by_courier));
  const id = p.order_id;
  switch (action) {
    case 'ship':
      await stockOut(tx, row.order_type, parcelId, actor);
      await tx.query(`UPDATE fulfillments SET status = 'shipped', shipped_at = now(), tracking_code = COALESCE($2, tracking_code) WHERE id = $1`, [parcelId, b.tracking_code ?? null]);
      await addEvent(tx, id, 'shipped', { parcel: parcelId }, actor);
      emit('order.shipped', { order_id: id, fulfillment_id: parcelId });
      break;
    case 'deliver': {
      if (p.status === 'packed') await stockOut(tx, row.order_type, parcelId, actor);
      await tx.query(`UPDATE fulfillments SET status = 'delivered', delivered_at = now(), shipped_at = COALESCE(shipped_at, now()), issue = NULL WHERE id = $1`, [parcelId]);
      // The courier collected the cash: record it (once; the reference makes a repeated delivery harmless).
      const cod = Math.min(Number(p.cod_amount ?? 0), outstanding(state));
      if (cod > 0) {
        const dup = await tx.query('SELECT 1 FROM order_transactions WHERE method = $1 AND reference = $2', ['cod', `cod:${parcelId}`]);
        if (!dup.rows[0]) await insertTxn(tx, id, 'payment', cod, 'cod', `cod:${parcelId}`, 'Cash collected on delivery', actor);
      }
      await addEvent(tx, id, 'delivered', { parcel: parcelId, cod_collected: cod }, actor);
      emit('order.delivered', { order_id: id, fulfillment_id: parcelId });
      break;
    }
    case 'mark_returning': {
      await tx.query(`UPDATE fulfillments SET status = 'returning', returning_at = now(), issue = COALESCE($2, issue) WHERE id = $1`, [parcelId, b.reason ?? null]);
      // Settled before it turned back: not any more (the trip back has its own charge to enter).
      await tx.query('UPDATE orders SET settled_at = NULL WHERE id = $1 AND settled_at IS NOT NULL', [id]);
      // A delivery the courier reversed (delivered, then returned): the cash recorded as collected on it never came, so
      // it comes off (else sending it again would go out with nothing to collect).
      const reversed = p.status === 'delivered'
        ? (await tx.query<{ amount: number }>(`DELETE FROM order_transactions WHERE order_id = $1 AND method = 'cod' AND reference = $2 RETURNING amount::float AS amount`,
          [id, `cod:${parcelId}`])).rows[0]?.amount ?? 0 : 0;
      await addEvent(tx, id, 'returning', { parcel: parcelId, reason: b.reason ?? null, ...(reversed ? { cod_reversed: reversed } : {}) }, actor);
      break;
    }
    case 'receive_return': {
      // The parcel is physically back: its units go back on the shelf, and what came back damaged is written off.
      const items = (await tx.query<{ order_item_id: string; quantity: number; variant_id: string | null }>(
        `SELECT fi.order_item_id, fi.quantity, i.variant_id FROM fulfillment_items fi JOIN order_items i ON i.id = fi.order_item_id WHERE fi.fulfillment_id = $1`, [parcelId])).rows;
      const broken = damagedOf(b.damaged, items);
      if (holdsStock(row.order_type)) {
        for (const it of items) {
          if (!it.variant_id) continue;
          await moveStock(tx, { variant_id: it.variant_id, delta: it.quantity, reason: 'sale_reversed', ref_type: 'order_item', ref_id: it.order_item_id, actor_id: actor.id });
          const d = broken.get(it.order_item_id) ?? 0;
          if (d > 0) await moveStock(tx, { variant_id: it.variant_id, delta: -d, reason: 'damage', ref_type: 'fulfillment', ref_id: parcelId, note: 'Came back damaged', actor_id: actor.id });
          // Sending it again: promise the units to this order once more.
          if (b.then === 'resend') await reserve(tx, { order_item_id: it.order_item_id, order_id: id, variant_id: it.variant_id, quantity: it.quantity, force: true });
        }
      }
      await tx.query(`UPDATE fulfillments SET status = 'returned', returned_at = now() WHERE id = $1`, [parcelId]);
      for (const [itemId, d] of broken) if (d > 0) await tx.query('UPDATE fulfillment_items SET damaged_quantity = $3 WHERE fulfillment_id = $1 AND order_item_id = $2', [parcelId, itemId, d]);
      // A completed order (the courier reversed a delivery) with nothing left delivered is open again, so it can be
      // cancelled (any money taken shows as owed back) or sent again.
      if (row.status === 'completed' && !state.parcels.some((x) => x.id !== parcelId && x.status === 'delivered')) {
        await tx.query(`UPDATE orders SET status = 'confirmed', completed_at = NULL WHERE id = $1`, [id]);
      }
      if (b.then === 'resend') await tx.query('UPDATE orders SET settled_at = NULL WHERE id = $1', [id]);
      await addEvent(tx, id, 'return_received', { parcel: parcelId, then: b.then ?? 'cancel', damaged: [...broken.values()].reduce((n, x) => n + x, 0) }, actor);
      // The courier's "receive it when it is back" flag is done once it's back.
      const cf = (await tx.query<{ id: string }>(`SELECT id FROM order_flags WHERE order_id = $1 AND status = 'open' AND type = 'courier_issue' AND source = 'courier'`, [id])).rows;
      for (const f of cf) await resolveFlag(tx, f.id, true, b.then === 'resend' ? 'Parcel back with us: sending it again' : 'Parcel back with us', actor, emit);
      await refresh(tx, id, emit, actor);
      if ((b.then ?? 'cancel') === 'cancel') {
        const { state: s2 } = await loadState(tx, id);
        if (s2.status !== 'cancelled') {
          // Nothing else went or is going to them: the order is cancelled. Otherwise these units are taken off it.
          if (!s2.parcels.some((x) => x.status === 'shipped' || x.status === 'returning' || x.status === 'delivered')) {
            if (s2.status !== 'completed') await cancelOrder(tx, id, { reason: b.reason ?? 'Returned to us (not delivered)', refund_later: true }, actor, emit);
          } else {
            await dropUnits(tx, id, items, actor, emit);
          }
        }
      }
      return;
    }
    case 'cancel': {
      const f = (await tx.query<{ courier: string; consignment_id: string | null }>('SELECT courier, consignment_id FROM fulfillments WHERE id = $1', [parcelId])).rows[0];
      await tx.query(`UPDATE fulfillments SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, [parcelId]);
      await addEvent(tx, id, 'parcel_cancelled', { parcel: parcelId, ...(f.consignment_id ? { booking_left: [f] } : {}) }, actor);
      break;
    }
  }
  await refresh(tx, id, emit, actor);
  if (action === 'deliver') await autoSettle(tx, id, actor);
}

// Units that came back undelivered and aren't going out again, while the rest of the order was (or is being)
// delivered: off the order, and off the bill (what was paid above it shows as refundable).
async function dropUnits(tx: Tx, id: string, lines: { order_item_id: string; quantity: number }[], actor: Actor, emit: Emit) {
  const { row } = await loadState(tx, id);
  let less = 0, units = 0;
  for (const l of lines) {
    const it = (await tx.query<{ quantity: number; dropped_quantity: number; unit_price: string }>('SELECT quantity, dropped_quantity, unit_price FROM order_items WHERE id = $1', [l.order_item_id])).rows[0];
    const n = Math.min(l.quantity, it.quantity - it.dropped_quantity);
    if (n <= 0) continue;
    await tx.query('UPDATE order_items SET dropped_quantity = dropped_quantity + $2 WHERE id = $1', [l.order_item_id, n]);
    less += Number(it.unit_price) * n; units += n;
  }
  if (!units) return;
  less = Math.round(less * 100) / 100;
  await tx.query(`UPDATE orders SET subtotal = GREATEST(0, subtotal - $2), total = GREATEST(0, subtotal - $2 + shipping_total - discount_total) WHERE id = $1`, [id, less]);
  await addEvent(tx, id, 'units_dropped', { units, amount: less, total_from: Number(row.total) }, actor);
  await refresh(tx, id, emit, actor);
}

// ---------------------------------------------------------------- settling

// The parcels a settlement covers: those that finished their trip (delivered, or coming back / back with us).
const FINISHED = ['delivered', 'returning', 'returned'];

async function settleable(tx: Pick<Tx, 'query'>, id: string) {
  const parcels = (await tx.query<{ id: string; status: string; courier_fee: number; fee_confirmed: boolean }>(
    `SELECT id, status, courier_fee, fee_confirmed FROM fulfillments WHERE order_id = $1 AND status <> 'cancelled'`, [id])).rows;
  return { parcels, finished: parcels.filter((p) => FINISHED.includes(p.status)), onTheRoad: parcels.some((p) => p.status === 'packed' || p.status === 'shipped') };
}

// Settle: record what the courier actually charged for each finished parcel (unchanged when not given) and close
// the books on the order. The courier charge feeds the order's profit.
export async function settleOrder(tx: Tx, id: string, b: { fees?: { parcel_id: string; courier_fee: number }[] }, actor: Actor, emit: Emit) {
  const { row } = await loadState(tx, id);
  if (row.status === 'draft' || row.status === 'pending') throw conflict('not_shipped', 'Only an order that went out with a courier can be settled');
  const { finished, onTheRoad } = await settleable(tx, id);
  if (!finished.length) throw conflict('not_finished', 'Settle once the parcel is delivered or coming back');
  if (onTheRoad) throw conflict('still_on_the_road', 'A parcel of this order is still with the courier');
  for (const f of b.fees ?? []) {
    if (!finished.some((p) => p.id === f.parcel_id)) throw badRequest('unknown_parcel', 'That parcel is not one to settle on this order');
    await tx.query('UPDATE fulfillments SET courier_fee = $2 WHERE id = $1', [f.parcel_id, f.courier_fee]);
  }
  await tx.query(`UPDATE fulfillments SET fee_confirmed = true WHERE order_id = $1 AND status = ANY($2)`, [id, FINISHED]);
  await tx.query('UPDATE orders SET settled_at = now() WHERE id = $1', [id]);
  const total = (await tx.query<{ s: number }>(`SELECT COALESCE(sum(courier_fee), 0)::float AS s FROM fulfillments WHERE order_id = $1 AND status = ANY($2)`, [id, FINISHED])).rows[0].s;
  await addEvent(tx, id, 'settled', { courier_charges: total }, actor);
  await refresh(tx, id, emit, actor);
}

// A delivered order whose every parcel's charge the courier already stated settles by itself.
async function autoSettle(tx: Tx, id: string, actor: Actor) {
  const { parcels, finished, onTheRoad } = await settleable(tx, id);
  if (onTheRoad || !parcels.length || finished.length !== parcels.length) return;
  if (!parcels.every((p) => p.status === 'delivered' && p.fee_confirmed)) return;
  await tx.query('UPDATE orders SET settled_at = now() WHERE id = $1 AND settled_at IS NULL', [id]);
  await addEvent(tx, id, 'settled', { courier_charges: parcels.reduce((n, p) => n + Number(p.courier_fee), 0), automatic: true }, actor);
}

// ---------------------------------------------------------------- after a delivery

export type ReturnKind = 'unwanted' | 'wrong_item' | 'damaged' | 'exchange' | 'other';
// Goods coming back from a delivered order (the resolve center's take back): kept open until they arrive, or received
// at once; money planned for when they're back is given then (receiveReturn).
export async function createReturn(tx: Tx, id: string, b: { items: { order_item_id: string; quantity: number; variant_id?: string | null }[]; reason?: string | null; fault: 'customer' | 'shop' | 'courier' | 'none';
  return_shipping_cost?: number; customer_paid?: number; note?: string | null; receive_now?: boolean; damaged?: Damaged;
  kind?: ReturnKind; write_off?: boolean; refund_on_receipt?: { amount: number; method: string } | null },
actor: Actor, emit: Emit) {
  const { state } = await loadState(tx, id);
  refuse(guard(state, 'create_return'));
  const prog = new Map(state.items.map((i) => [i.id, i]));
  const delivered = (await tx.query<{ id: string; delivered_quantity: number; returned_quantity: number }>('SELECT id, delivered_quantity, returned_quantity FROM order_items WHERE order_id = $1', [id])).rows;
  const open = (await tx.query<{ items: { order_item_id: string; quantity: number }[] }>(`SELECT items FROM order_returns WHERE order_id = $1 AND status = 'requested'`, [id])).rows.flatMap((r) => r.items);
  for (const l of b.items) {
    const it = delivered.find((d) => d.id === l.order_item_id);
    if (!it || !prog.has(l.order_item_id)) throw badRequest('unknown_item', 'An item is not on this order');
    const pending = open.filter((x) => x.order_item_id === l.order_item_id).reduce((s, x) => s + x.quantity, 0);
    if (!Number.isInteger(l.quantity) || l.quantity <= 0 || l.quantity > it.delivered_quantity - it.returned_quantity - pending) throw conflict('over_return', 'More units than were delivered and not yet returned');
  }
  const rid = newId('return');
  const later = b.refund_on_receipt && b.refund_on_receipt.amount > 0 ? b.refund_on_receipt : null;
  await tx.query(`INSERT INTO order_returns (id, order_id, reason, fault, items, return_shipping_cost, customer_paid, note, created_by, kind, write_off, refund_amount, refund_method)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
  [rid, id, b.reason ?? null, b.fault, JSON.stringify(b.items), b.return_shipping_cost ?? 0, b.customer_paid ?? 0, b.note ?? null, actor.id,
    b.kind ?? 'other', !!b.write_off, later?.amount ?? 0, later?.method ?? null]);
  await addEvent(tx, id, 'return_requested', { return: rid, units: b.items.reduce((s, l) => s + l.quantity, 0), fault: b.fault, kind: b.kind ?? 'other' }, actor);
  if (b.receive_now) await receiveReturn(tx, rid, { damaged: b.damaged ?? !!b.write_off }, actor, emit);
  await refresh(tx, id, emit, actor);
  return rid;
}

export async function receiveReturn(tx: Tx, returnId: string, b: { damaged: Damaged }, actor: Actor, emit: Emit) {
  const r = (await tx.query<{ id: string; order_id: string; status: string; items: { order_item_id: string; quantity: number; variant_id?: string | null }[]; refund_amount: number; refund_method: string | null }>(
    'SELECT id, order_id, status, items, refund_amount::float AS refund_amount, refund_method FROM order_returns WHERE id = $1 FOR UPDATE', [returnId])).rows[0];
  if (!r) throw notFound('No such return');
  if (r.status !== 'requested') throw conflict('already_received', 'This return was already received or cancelled');
  const { row } = await loadState(tx, r.order_id);
  const broken = damagedOf(b.damaged, r.items);
  for (const l of r.items) {
    const it = (await tx.query<{ variant_id: string | null }>('SELECT variant_id FROM order_items WHERE id = $1', [l.order_item_id])).rows[0];
    await tx.query('UPDATE order_items SET returned_quantity = returned_quantity + $2 WHERE id = $1', [l.order_item_id, l.quantity]);
    // What physically comes back: the line's product, or (a wrong item sent) what was really sent.
    const variant = l.variant_id ?? it?.variant_id;
    if (!holdsStock(row.order_type) || !variant) continue;
    // Received first (they physically exist and their cost comes off the sale) ...
    await moveStock(tx, { variant_id: variant, delta: l.quantity, reason: 'return', ref_type: 'order_item', ref_id: l.order_item_id, actor_id: actor.id });
    // ... then written off if they arrived broken, so the loss reads as damage, not as a phantom sale.
    const d = broken.get(l.order_item_id) ?? 0;
    if (d > 0) await moveStock(tx, { variant_id: variant, delta: -d, reason: 'damage', ref_type: 'return', ref_id: returnId, note: 'Returned damaged', actor_id: actor.id });
  }
  const units = [...broken.values()].reduce((n, x) => n + x, 0);
  await tx.query(`UPDATE order_returns SET status = 'received', received_at = now(), damaged = $2, items = $3 WHERE id = $1`,
    [returnId, units > 0, JSON.stringify(r.items.map((l) => ({ ...l, damaged: broken.get(l.order_item_id) ?? 0 })))]);
  await addEvent(tx, r.order_id, 'return_received', { return: returnId, damaged: units }, actor);
  await refresh(tx, r.order_id, emit, actor);
  // The money promised for when it's back: off what they still owe, the rest refunded.
  if (r.refund_amount > 0) {
    await giveBack(tx, r.order_id, r.refund_amount, r.refund_method ?? 'bkash', 'Refund for returned goods', actor, emit);
    await tx.query('UPDATE order_returns SET refund_amount = 0 WHERE id = $1', [returnId]);
  }
}

// We sent the wrong product: the line's product never left the shelf (back in stock), what was sent did (out of
// stock), so the shelf matches what really happened. Its own return then brings back what was sent.
export async function recordWrongItems(tx: Tx, id: string, lines: { order_item_id: string; quantity: number; sent_variant_id: string }[], actor: Actor) {
  const { row } = await loadState(tx, id);
  if (!holdsStock(row.order_type) || !lines.length) return 0;
  let n = 0;
  for (const l of lines) {
    const it = (await tx.query<{ variant_id: string | null; title: string }>('SELECT variant_id, title FROM order_items WHERE id = $1 AND order_id = $2', [l.order_item_id, id])).rows[0];
    if (!it?.variant_id || it.variant_id === l.sent_variant_id || l.quantity <= 0) continue;
    const ok = (await tx.query('SELECT 1 FROM variants WHERE id = $1 AND deleted_at IS NULL', [l.sent_variant_id])).rows[0];
    if (!ok) throw badRequest('unknown_variant', 'The product they got isn\'t in the catalog');
    await moveStock(tx, { variant_id: it.variant_id, delta: l.quantity, reason: 'sale_reversed', ref_type: 'order_item', ref_id: l.order_item_id, note: 'Wrong item sent: this one never left', actor_id: actor.id });
    await moveStock(tx, { variant_id: l.sent_variant_id, delta: -l.quantity, reason: 'sale', ref_type: 'order_item', ref_id: l.order_item_id, note: `Sent by mistake (order #${row.display_id})`, actor_id: actor.id });
    n += l.quantity;
  }
  if (n) await addEvent(tx, id, 'wrong_item_recorded', { units: n }, actor);
  return n;
}

// Money back to a customer: the bill goes down by it (the order is worth that much less), and what they already paid
// above the new bill is refunded. So nothing they're given back is ever left showing as owed. Returns how it went: the
// part taken off what they still owed, and the part refunded.
export async function giveBack(tx: Tx, id: string, amount: number, method: string, note: string, actor: Actor, emit: Emit) {
  const { state } = await loadState(tx, id);
  const cut = Math.round(Math.min(amount, state.total) * 100) / 100;
  if (cut <= 0) return { credit: 0, refunded: 0 };
  const newTotal = Math.round((state.total - cut) * 100) / 100;
  // Paid above the new bill comes back (no more than this, nor than may be refunded).
  const refunded = Math.round(Math.max(0, Math.min(cut, netPaid(state) - newTotal, refundable(state))) * 100) / 100;
  const credit = Math.round((cut - refunded) * 100) / 100;
  await tx.query('UPDATE orders SET discount_total = discount_total + $2, total = GREATEST(0, total - $2) WHERE id = $1', [id, cut]);
  if (credit > 0) await addEvent(tx, id, 'credited', { amount: credit, note }, actor);
  await refresh(tx, id, emit, actor);
  if (refunded > 0) await recordRefund(tx, id, { amount: refunded, method, note }, actor, emit);
  return { credit, refunded };
}

export async function cancelReturn(tx: Tx, returnId: string, actor: Actor, emit: Emit) {
  const r = (await tx.query<{ order_id: string; status: string }>('SELECT order_id, status FROM order_returns WHERE id = $1 FOR UPDATE', [returnId])).rows[0];
  if (!r) throw notFound('No such return');
  if (r.status !== 'requested') throw conflict('not_open', 'Only an open return can be cancelled');
  await tx.query(`UPDATE order_returns SET status = 'cancelled' WHERE id = $1`, [returnId]);
  await addEvent(tx, r.order_id, 'return_cancelled', { return: returnId }, actor);
  await refresh(tx, r.order_id, emit, actor);
}

// ---------------------------------------------------------------- order care

export async function addFlag(tx: Tx, id: string, b: { type: string; note?: string | null; follow_up_on?: string | null; source?: 'staff' | 'courier' | 'ai' | 'system' }, actor: Actor, emit: Emit) {
  const { row } = await loadState(tx, id);
  // A cancelled order has nothing left to resolve (and no list would show the flag).
  if (row.status === 'cancelled') throw conflict('cancelled', 'The order is cancelled: nothing to flag');
  // One open flag per type and order.
  const ex = (await tx.query<{ id: string }>(`SELECT id FROM order_flags WHERE order_id = $1 AND type = $2 AND status = 'open'`, [id, b.type])).rows[0];
  if (ex) {
    await tx.query('UPDATE order_flags SET note = COALESCE($2, note), follow_up_on = COALESCE($3, follow_up_on) WHERE id = $1', [ex.id, b.note ?? null, b.follow_up_on ?? null]);
    await addEvent(tx, id, 'flag_updated', { flag: ex.id, type: b.type }, actor);
    emit('order.updated', { order_id: id });
    return ex.id;
  }
  const fid = newId('flag');
  await tx.query(`INSERT INTO order_flags (id, order_id, type, note, follow_up_on, source, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [fid, id, b.type, b.note ?? null, b.follow_up_on ?? null, b.source ?? 'staff', actor.id]);
  await addEvent(tx, id, 'flag_added', { flag: fid, type: b.type, note: b.note ?? null, follow_up_on: b.follow_up_on ?? null }, actor);
  emit('order.updated', { order_id: id });
  return fid;
}

export async function resolveFlag(tx: Tx, flagId: string, resolve: boolean, note: string | null, actor: Actor, emit: Emit) {
  const f = (await tx.query<{ order_id: string; status: string; type: string }>('SELECT order_id, status, type FROM order_flags WHERE id = $1 FOR UPDATE', [flagId])).rows[0];
  if (!f) throw notFound('No such flag');
  if (resolve && f.status === 'resolved') return;
  if (!resolve && f.status === 'open') return;
  if (!resolve) {
    const o = (await tx.query<{ status: string }>('SELECT status FROM orders WHERE id = $1', [f.order_id])).rows[0];
    if (o?.status === 'cancelled') throw conflict('cancelled', 'The order is cancelled: its flags stay closed');
  }
  if (resolve) {
    await tx.query(`UPDATE order_flags SET status = 'resolved', resolved_at = now(), resolved_by = $2, resolution_note = $3 WHERE id = $1`, [flagId, actor.id, note]);
  } else {
    await tx.query(`UPDATE order_flags SET status = 'open', resolved_at = NULL, resolved_by = NULL, resolution_note = NULL WHERE id = $1`, [flagId]);
  }
  await addEvent(tx, f.order_id, resolve ? 'flag_resolved' : 'flag_reopened', { flag: flagId, type: f.type, note }, actor);
  emit('order.updated', { order_id: f.order_id });
}

export async function addNote(tx: Tx, id: string, text: string, actor: Actor, emit: Emit) {
  await loadState(tx, id, false);
  await addEvent(tx, id, 'note', { text }, actor);
  emit('order.updated', { order_id: id });
}

// Erase a mistaken order from the books (soft: the row stays for recovery). Its reservations are released and any
// stock that left comes back, so the shelf is as if it never happened.
export async function deleteOrder(tx: Tx, id: string, actor: Actor) {
  await loadState(tx, id);
  await releaseOrder(tx, id);
  const moved = (await tx.query<{ variant_id: string; delta: number }>(
    `SELECT m.variant_id, sum(m.delta)::int AS delta FROM stock_movements m JOIN order_items i ON i.id = m.ref_id
     WHERE m.ref_type = 'order_item' AND i.order_id = $1 GROUP BY m.variant_id`, [id])).rows;
  for (const m of moved) {
    if (m.delta !== 0) await moveStock(tx, { variant_id: m.variant_id, delta: -m.delta, reason: 'adjustment', ref_type: 'order_deleted', ref_id: id, note: 'Order deleted', actor_id: actor.id });
  }
  await tx.query(`UPDATE orders SET deleted_at = now() WHERE id = $1`, [id]);
  // An exchange's other side no longer points at it.
  await tx.query('UPDATE orders SET replaced_by_order_id = NULL WHERE replaced_by_order_id = $1', [id]);
  await tx.query('UPDATE order_returns SET replacement_order_id = NULL WHERE replacement_order_id = $1', [id]);
  await tx.query(`INSERT INTO audit_log (actor_id, actor_name, action, entity, entity_id) VALUES ($1, $2, 'order.deleted', 'order', $3)`, [actor.id, actor.name, id]);
}
