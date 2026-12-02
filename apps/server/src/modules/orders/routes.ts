// Admin order API: lists and the processing queue, the order page, every action, bulk actions, and quick orders
// (staff taking an order by phone, chat or at the counter).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { badRequest, conflict, forbidden } from '../../lib/errors.ts';
import { actorOf, can, parse, qBool, qInt, qList, requireStaff, type Actor } from '../../http.ts';
import { bookParcel, courierReady } from '../couriers/service.ts';
import { ISSUES, orderDetail, listOrders, pickList, stageCounts } from './queries.ts';
import {
  addFlag, addNote, allocateOrder, loadState, setDeliveryTiming, cancelOrder, cancelReturn, completeOrder, confirmOrder, createOrder, createParcel, deleteOrder,
  updateOrder, settleOrder, parcelAction, placeOrder, priceOrder, recordPayment, recordRefund, receiveReturn, resolveFlag, runOrderTx, setHold, setProduction,
} from './service.ts';
import { ORDER_TYPES, PAYMENT_METHODS, SOURCES, STAGES, TRANSACTION_METHODS, remainingToFulfil } from './state.ts';
import { sendInvoiceLink, sendTrackingLink } from './tracking.ts';
import { resolveOrder } from './resolve.ts';
import { lastStep, revertLast, revertPreview } from './revert.ts';
import { readPaste } from './paste.ts';

const money = z.number().min(0).max(1e9);
const Item = z.object({
  variant_id: z.string().nullable().optional(), quantity: z.number().int().min(1).max(1000),
  unit_price: money.optional(), title: z.string().trim().max(300).optional(), variant_title: z.string().trim().max(200).nullable().optional(),
});
// A billing address different from the delivery one (null or left out: bill the delivery address).
export const Billing = z.object({
  name: z.string().trim().max(100).nullable().optional(), phone: z.string().max(30).nullable().optional(),
  address: z.string().trim().min(3).max(500), area: z.string().trim().max(100).nullable().optional(), district: z.string().trim().min(2).max(60),
});
const QuickOrder = z.object({
  status: z.enum(['draft', 'pending', 'confirmed']).default('confirmed'),
  source: z.enum(SOURCES).default('facebook'),
  order_type: z.enum(ORDER_TYPES).optional(),
  customer: z.object({ name: z.string().trim().min(1).max(100), phone: z.string().max(30), email: z.string().email().nullable().optional(), alt_phone: z.string().max(30).nullable().optional() }),
  shipping: z.object({ address: z.string().trim().min(3).max(500), area: z.string().trim().max(100).nullable().optional(), district: z.string().trim().min(2).max(60) }),
  billing: Billing.nullable().optional(),
  customer_note: z.string().max(1000).nullable().optional(),
  payment_method: z.enum(PAYMENT_METHODS).default('cod'),
  items: z.array(Item).min(1).max(100),
  shipping_total: money.optional(), discount_total: money.optional(), promo_code: z.string().max(50).nullable().optional(),
  production_cost: money.optional(),
  advance: z.object({ amount: money, method: z.enum(TRANSACTION_METHODS), reference: z.string().max(100).nullable().optional() }).nullable().optional(),
  conversation_id: z.string().nullable().optional(),
  delivery_timing: z.enum(['early', 'later', 'on_date']).nullable().optional(), delivery_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});
// The Edit order window: the order as it should be (see updateOrder for what may change when).
const OrderUpdate = z.object({
  source: z.enum(SOURCES).optional(), order_type: z.enum(ORDER_TYPES).nullable().optional(),
  customer: QuickOrder.shape.customer, shipping: QuickOrder.shape.shipping, billing: Billing.nullable().optional(),
  customer_note: z.string().max(1000).nullable().optional(), items: z.array(Item).min(1).max(100),
  shipping_total: money.optional(), discount_total: money.optional(),
  delivery_timing: z.enum(['early', 'later', 'on_date']).nullable().optional(), delivery_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});
const Quote = QuickOrder.pick({ items: true, shipping: true, shipping_total: true, discount_total: true, promo_code: true, order_type: true });

const List = z.object({
  q: z.string().max(100).optional(), status: qList, stage: z.enum(STAGES).optional(), payment_status: qList, fulfillment_status: qList,
  source: qList, order_type: z.enum(ORDER_TYPES).optional(), from: z.string().optional(), to: z.string().optional(), customer_id: z.string().optional(),
  flagged: qBool, on_hold: qBool, courier: z.string().optional(), carry: qBool, sort: z.enum(['newest', 'oldest', 'waiting']).default('newest'),
  limit: qInt(50, 1, 200), offset: qInt(0, 0, 1e6), issue: z.enum(ISSUES).optional(),
});

const Pay = z.object({ amount: money.positive(), method: z.enum(TRANSACTION_METHODS), reference: z.string().max(100).nullable().optional(), note: z.string().max(500).nullable().optional() });
const Lines = z.array(z.object({ order_item_id: z.string(), quantity: z.number().int().min(1) })).max(200);
// What came back damaged: all of it (true), none (false), or so many of each line.
const Damaged = z.union([z.boolean(), z.array(z.object({ order_item_id: z.string(), quantity: z.number().int().min(0) })).max(200)]);

export const BULK_ACTIONS = ['allocate', 'settle', 'send_tracking', 'send_invoice', 'ready', 'receive_return', 'confirm', 'pack', 'book', 'ship', 'deliver', 'cancel', 'hold', 'release_hold', 'note', 'flag', 'resolve_flags', 'revert'] as const;
const Bulk = z.object({
  action: z.enum(BULK_ACTIONS), ids: z.array(z.string()).min(1).max(100),
  courier: z.string().optional(), reason: z.string().max(500).optional(), text: z.string().max(2000).optional(),
  then: z.enum(['cancel', 'resend']).optional(),
  // Revert: back to just after these steps (each order's last step before a bulk action), so everything the action did
  // is undone (packing and booking, say, are two steps); without, each order goes back one step.
  marks: z.record(z.string(), z.number().int()).optional(),
  flag: z.object({ type: z.string(), note: z.string().max(1000).optional(), follow_up_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).optional(),
});
const BULK_PERMISSION: Record<(typeof BULK_ACTIONS)[number], string> = {
  allocate: 'orders:write', settle: 'orders:write', send_tracking: 'orders:write', send_invoice: 'orders:write', ready: 'orders:write', receive_return: 'orders:write', confirm: 'orders:write', pack: 'orders:write', book: 'orders:write', ship: 'orders:write', deliver: 'orders:write', cancel: 'orders:write',
  hold: 'orders:write', release_hold: 'orders:write', note: 'orders:write', flag: 'orders:write', resolve_flags: 'orders:write', revert: 'orders:write',
};

export function registerOrderRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const W = { preHandler: requireStaff('orders:write') };
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;
  const detail = (oid: string) => orderDetail(ctx, db, oid);
  // Run an order action and answer with the fresh order page.
  const act = async (oid: string, fn: Parameters<typeof runOrderTx>[1]) => { await runOrderTx(ctx, fn); return detail(oid); };

  app.get('/admin/orders', { preHandler: requireStaff('orders:read') }, async (req) => listOrders(db, parse(List, req.query)));
  // The stage tabs' counts, for the same search, filters and period as the list.
  app.get('/admin/orders/processing', { preHandler: requireStaff('orders:read') }, async (req) => {
    const { stage: _s, sort: _o, limit: _l, offset: _f, issue: _i, ...f } = parse(List, req.query);
    return stageCounts(db, f);
  });
  app.get('/admin/orders/pick-list', { preHandler: requireStaff('orders:read') }, async (req) => {
    const { ids } = parse(z.object({ ids: qList }), req.query);
    return { items: await pickList(db, ids ?? []) };
  });
  app.get('/admin/orders/:id', { preHandler: requireStaff('orders:read') }, async (req) => detail(id(req)));

  // Price an order before placing it (the quick-order form's live total).
  app.post('/admin/orders/quote', W, async (req) => {
    const b = parse(Quote, req.body);
    const p = await priceOrder(db, b, null);
    return { subtotal: p.subtotal, shipping_total: p.shipping_total, discount_total: p.discount_total, total: p.total, order_type: p.order_type, zone: p.zone?.name ?? null,
      lines: p.lines.map((l) => ({ variant_id: l.variant?.id ?? null, title: l.title, variant_title: l.variant_title, quantity: l.quantity, unit_price: l.unit_price })) };
  });

  // Paste to fill: a confirmation message or a screenshot of one, read into the New order form's fields (nothing saved).
  app.post('/admin/orders/read-paste', { ...W, bodyLimit: 12 * 1024 * 1024 }, async (req) => {
    const b = parse(z.object({ text: z.string().max(20_000).optional(),
      image: z.object({ data: z.string().max(11_000_000), media_type: z.enum(['image/jpeg', 'image/png', 'image/webp', 'image/gif']) }).optional() }), req.body);
    return readPaste(ctx, db, b);
  });

  app.post('/admin/orders', W, async (req) => {
    const b = parse(QuickOrder, req.body);
    const created = await runOrderTx(ctx, (tx, emit) => createOrder(tx, { ...b, created_via: 'staff' }, actorOf(req), emit));
    return detail(created.id);
  });

  app.post('/admin/orders/:id/place', W, async (req) => act(id(req), (tx, emit) => placeOrder(tx, id(req), actorOf(req), emit, parse(z.object({ confirm: z.boolean().default(false) }), req.body))));
  app.post('/admin/orders/:id/confirm', W, async (req) => act(id(req), (tx, emit) => confirmOrder(tx, id(req), actorOf(req), emit)));
  // Resolve a flagged order: back to work, cancelled, deleted, or delivered directly (with its cost and the money collected).
  app.post('/admin/orders/:id/resolve', W, async (req) => {
    const note = z.string().max(500).nullable().optional();
    const cash = z.object({ amount: money, method: z.enum(TRANSACTION_METHODS) });
    const b = parse(z.discriminatedUnion('outcome', [
      z.object({ outcome: z.literal('return'), note }),
      z.object({ outcome: z.literal('cancel'), note }),
      z.object({ outcome: z.literal('delete'), note }),
      z.object({ outcome: z.literal('delivered'), note, delivery_cost: money, payment: cash.nullable().optional() }),
      z.object({ outcome: z.literal('handled'), note, how: z.enum(['delivered', 'returned']), cost: money, payment: cash.nullable().optional(), damaged: Damaged.optional() }),
      z.object({ outcome: z.literal('send_back'), note, reason: z.enum(['refused', 'denied', 'cancelled']), paid: cash.nullable().optional(), block: z.boolean().optional(), keep_advance: z.boolean().optional() }),
      z.object({ outcome: z.literal('take_back'), note, kind: z.enum(['wrong_item', 'damaged', 'unwanted', 'exchange']),
        items: z.array(z.object({ order_item_id: z.string(), quantity: z.number().int().min(1), sent_variant_id: z.string().nullable().optional() })).max(200),
        kept_wrong: z.array(z.object({ order_item_id: z.string(), quantity: z.number().int().min(1), sent_variant_id: z.string() })).max(200).optional(),
        damaged: Damaged.optional(),
        write_off: z.boolean().optional(), received: z.boolean().optional(), return_cost: money.optional(), customer_pays: money.optional(),
        at_door: z.object({ collected: money }).nullable().optional(), waive: money.optional(),
        remedy: z.enum(['replace', 'refund', 'none']).optional(),
        replacement: z.object({ items: z.array(Item.extend({ replaces_item_id: z.string().nullable().optional() })).min(1).max(50), free: z.boolean(), delivery_charge: money }).nullable().optional(),
        compensation: cash.nullable().optional(),
        refund: cash.extend({ when: z.enum(['now', 'on_receipt']) }).nullable().optional() }),
      z.object({ outcome: z.literal('compensate'), note, amount: money.positive(), method: z.enum(TRANSACTION_METHODS) }),
    ]), req.body);
    if (b.outcome === 'delete' && !can(req, 'orders:delete_order')) throw forbidden('Deleting orders needs the "delete orders" permission');
    if ((b.outcome === 'compensate' || (b.outcome === 'take_back' && ((b.refund?.amount ?? 0) > 0 || (b.compensation?.amount ?? 0) > 0) && b.remedy !== 'none')) && !can(req, 'orders:refund')) {
      throw forbidden('Refunds need the refund permission');
    }
    await runOrderTx(ctx, (tx, emit) => resolveOrder(ctx, tx, id(req), b, actorOf(req), emit));
    return b.outcome === 'delete' ? { deleted: true } : detail(id(req));
  });
  // Send the tracking link by SMS and into the order's chat (when it has one).
  app.post('/admin/orders/:id/send-tracking', W, async (req) => ({ tracking: await sendTrackingLink(ctx, id(req), actorOf(req)) }));
  // Revert: the order's latest step undone (then the one before, and so on). GET says what it would do; POST does it
  // (with the step it was shown, so it never undoes something else that happened meanwhile).
  app.get('/admin/orders/:id/revert', { preHandler: requireStaff('orders:read') }, async (req) => revertPreview(ctx, id(req), can(req, 'orders:refund')));
  app.post('/admin/orders/:id/revert', W, async (req) => {
    const b = parse(z.object({ step: z.number().int().optional() }), req.body ?? {});
    return act(id(req), async (tx, emit) => { await revertLast(tx, id(req), actorOf(req), emit, { step: b.step, canRefund: can(req, 'orders:refund') }); });
  });
  // Send the invoice link (the storefront's invoice page) by SMS and into the order's chat.
  app.post('/admin/orders/:id/send-invoice', W, async (req) => ({ invoice: await sendInvoiceLink(ctx, id(req), actorOf(req)) }));
  app.post('/admin/orders/:id/settle', W, async (req) => {
    const b = parse(z.object({ fees: z.array(z.object({ parcel_id: z.string(), courier_fee: money })).max(20).optional() }), req.body ?? {});
    return act(id(req), (tx, emit) => settleOrder(tx, id(req), b, actorOf(req), emit));
  });
  app.post('/admin/orders/:id/allocate', W, async (req) => act(id(req), async (tx, emit) => { await allocateOrder(tx, id(req), actorOf(req), emit); }));
  app.post('/admin/orders/:id/complete', W, async (req) => act(id(req), (tx, emit) => completeOrder(tx, id(req), actorOf(req), emit)));
  app.post('/admin/orders/:id/cancel', W, async (req) => {
    const b = parse(z.object({ reason: z.string().max(500).nullable().optional(), refund_amount: money.optional(), refund_method: z.enum(TRANSACTION_METHODS).optional(), refund_later: z.boolean().default(false) }), req.body);
    if (b.refund_amount && !can(req, 'orders:refund')) throw forbidden('Refunds need the refund permission');
    return act(id(req), (tx, emit) => cancelOrder(tx, id(req), b, actorOf(req), emit));
  });
  app.post('/admin/orders/:id/hold', W, async (req) => {
    const b = parse(z.object({ hold: z.boolean(), reason: z.string().max(500).nullable().optional() }), req.body);
    return act(id(req), (tx, emit) => setHold(tx, id(req), b.hold, b.reason ?? null, actorOf(req), emit));
  });
  // When the customer wants it: early, later (optionally not before a day), on a set day, or as usual (null).
  app.post('/admin/orders/:id/delivery-timing', W, async (req) => {
    const b = parse(z.object({ timing: z.enum(['early', 'later', 'on_date']).nullable(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }), req.body);
    return act(id(req), (tx, emit) => setDeliveryTiming(tx, id(req), b, actorOf(req), emit));
  });
  app.post('/admin/orders/:id/production', W, async (req) => {
    const b = parse(z.object({ to: z.enum(['in_production', 'ready']), production_cost: money.optional(), production_freight: money.optional() }), req.body);
    return act(id(req), (tx, emit) => setProduction(tx, id(req), b.to, b, actorOf(req), emit));
  });
  app.post('/admin/orders/:id/update', W, async (req) => {
    const b = parse(OrderUpdate, req.body);
    let changed: string[] = [];
    await runOrderTx(ctx, async (tx, emit) => { changed = await updateOrder(tx, id(req), b, actorOf(req), emit); });
    return { ...(await detail(id(req))), changed };
  });
  app.post('/admin/orders/:id/payments', W, async (req) => act(id(req), (tx, emit) => recordPayment(tx, id(req), parse(Pay, req.body), actorOf(req), emit)));
  app.post('/admin/orders/:id/refunds', { preHandler: requireStaff('orders:refund') }, async (req) =>
    act(id(req), (tx, emit) => recordRefund(tx, id(req), parse(Pay, req.body), actorOf(req), emit)));
  app.post('/admin/orders/:id/notes', W, async (req) => act(id(req), (tx, emit) => addNote(tx, id(req), parse(z.object({ text: z.string().trim().min(1).max(2000) }), req.body).text, actorOf(req), emit)));

  // Parcels
  app.post('/admin/orders/:id/parcels', W, async (req) => {
    const b = parse(z.object({ lines: Lines.optional(), courier: z.string().optional(), cod_amount: money.nullable().optional(), courier_fee: money.optional(),
      note: z.string().max(500).nullable().optional(), book: z.boolean().default(false) }), req.body);
    const booking = b.book && b.courier && b.courier !== 'manual';
    if (booking) await courierReady(ctx, b.courier!); // not packed for a courier that can't take it
    const pid = await runOrderTx(ctx, (tx, emit) => createParcel(tx, ctx, id(req), b, actorOf(req), emit));
    if (booking) await bookParcel(ctx, pid, b.courier!, actorOf(req));
    return detail(id(req));
  });
  app.post('/admin/parcels/:id/book', W, async (req) => {
    const b = parse(z.object({ courier: z.string() }), req.body);
    await bookParcel(ctx, id(req), b.courier, actorOf(req));
    const oid = (await db.query<{ order_id: string }>('SELECT order_id FROM fulfillments WHERE id = $1', [id(req)])).rows[0].order_id;
    return detail(oid);
  });
  app.post('/admin/parcels/:id/:action', W, async (req) => {
    const { action } = req.params as { action: string };
    if (!['ship', 'deliver', 'mark_returning', 'receive_return', 'cancel'].includes(action)) throw badRequest('unknown_action');
    const b = parse(z.object({ then: z.enum(['cancel', 'resend']).optional(), reason: z.string().max(500).nullable().optional(),
      tracking_code: z.string().max(100).nullable().optional(), courier_fee: money.optional(), damaged: Damaged.optional() }), req.body);
    const oid = (await db.query<{ order_id: string }>('SELECT order_id FROM fulfillments WHERE id = $1', [id(req)])).rows[0]?.order_id;
    if (!oid) throw badRequest('unknown_parcel');
    if (b.courier_fee !== undefined) await db.query('UPDATE fulfillments SET courier_fee = $2 WHERE id = $1', [id(req), b.courier_fee]);
    return act(oid, (tx, emit) => parcelAction(tx, id(req), action as 'ship', b, actorOf(req), emit));
  });

  // Goods coming back (a return or an exchange's old goods): arrived, or not coming after all.
  app.post('/admin/returns/:id/receive', W, async (req) => {
    const b = parse(z.object({ damaged: Damaged.default(false) }), req.body);
    const oid = (await db.query<{ order_id: string }>('SELECT order_id FROM order_returns WHERE id = $1', [id(req)])).rows[0]?.order_id;
    if (!oid) throw badRequest('unknown_return');
    return act(oid, (tx, emit) => receiveReturn(tx, id(req), b, actorOf(req), emit));
  });
  app.post('/admin/returns/:id/cancel', W, async (req) => {
    const oid = (await db.query<{ order_id: string }>('SELECT order_id FROM order_returns WHERE id = $1', [id(req)])).rows[0]?.order_id;
    if (!oid) throw badRequest('unknown_return');
    return act(oid, (tx, emit) => cancelReturn(tx, id(req), actorOf(req), emit));
  });
  // Order care
  app.post('/admin/orders/:id/flags', W, async (req) => {
    const b = parse(z.object({ type: z.string().min(1).max(40), note: z.string().max(1000).nullable().optional(), follow_up_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }), req.body);
    const types = (await ctx.settings.get('orders')).flag_types.map((t) => t.key);
    if (!types.includes(b.type)) throw badRequest('unknown_flag_type', 'Choose one of the flag types in Settings → Orders');
    return act(id(req), (tx, emit) => addFlag(tx, id(req), b, actorOf(req), emit).then(() => undefined));
  });
  app.post('/admin/flags/:id', W, async (req) => {
    const b = parse(z.object({ resolve: z.boolean(), note: z.string().max(1000).nullable().optional() }), req.body);
    const oid = (await db.query<{ order_id: string }>('SELECT order_id FROM order_flags WHERE id = $1', [id(req)])).rows[0]?.order_id;
    if (!oid) throw badRequest('unknown_flag');
    return act(oid, (tx, emit) => resolveFlag(tx, id(req), b.resolve, b.note ?? null, actorOf(req), emit));
  });

  app.delete('/admin/orders/:id', { preHandler: requireStaff('orders:delete_order') }, async (req) => {
    const b = parse(z.object({ confirm: z.literal('delete order') }), req.query);
    void b;
    await db.tx((tx) => deleteOrder(tx, id(req), actorOf(req)));
    return { ok: true };
  });

  // Bulk: up to 100 orders, one action. Each order runs in its own transaction through the same functions as the
  // single-order routes, so one refusal never undoes the others; the answer is one result per order.
  app.post('/admin/orders/bulk', W, async (req) => {
    const b = parse(Bulk, req.body);
    if (!can(req, BULK_PERMISSION[b.action])) throw forbidden();
    const actor = actorOf(req);
    const results: { id: string; ok: boolean; error?: string; message?: string; mark?: number }[] = [];
    const lastStepId = async (oid: string) => (await db.query<{ n: number }>('SELECT COALESCE(max(id), 0)::int AS n FROM order_steps WHERE order_id = $1', [oid])).rows[0].n;
    for (const oid of [...new Set(b.ids)]) {
      try {
        const mark = await lastStepId(oid); // what Revert goes back to, to undo all this did
        await runBulkOne(ctx, b, oid, actor, can(req, 'orders:refund'));
        results.push({ id: oid, ok: true, mark });
      } catch (e) {
        results.push({ id: oid, ok: false, error: (e as { code?: string }).code ?? 'error', message: (e as Error).message });
      }
    }
    await db.query(`INSERT INTO audit_log (actor_id, actor_name, action, entity, data) VALUES ($1, $2, $3, 'order', $4)`,
      [actor.id, actor.name, `orders.bulk_${b.action}`, JSON.stringify({ ids: b.ids, ok: results.filter((r) => r.ok).length })]);
    return { results, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length };
  });
}

async function runBulkOne(ctx: Ctx, b: z.infer<typeof Bulk>, oid: string, actor: Actor, canRefund: boolean) {
  const openParcels = async (status: string) => (await ctx.db.query<{ id: string }>('SELECT id FROM fulfillments WHERE order_id = $1 AND status = $2', [oid, status])).rows;
  switch (b.action) {
    case 'allocate': return runOrderTx(ctx, (tx, emit) => allocateOrder(tx, oid, actor, emit));
    // Bulk settle keeps each parcel's charge as it stands (booked rate, or what the courier stated).
    // Counts as done when it reached the customer one way or the other; otherwise says why not.
    // Production finished (pre-orders, custom pieces, the made part of a mixed order).
    case 'ready': return runOrderTx(ctx, (tx, emit) => setProduction(tx, oid, 'ready', {}, actor, emit));
    // A parcel that came back is on the shelf again; then the order is cancelled, or the parcel goes out again.
    case 'receive_return': {
      const back = await openParcels('returning');
      if (!back.length) throw badRequest('nothing_returning', 'No parcel of this order is coming back');
      for (const p of back) await runOrderTx(ctx, (tx, emit) => parcelAction(tx, p.id, 'receive_return', { then: b.then ?? 'cancel' }, actor, emit));
      return;
    }
    case 'send_tracking': {
      const r = await sendTrackingLink(ctx, oid, actor);
      if (!r.sent) throw conflict('not_sent', r.message);
      return;
    }
    case 'send_invoice': {
      const r = await sendInvoiceLink(ctx, oid, actor);
      if (!r.sent) throw conflict('not_sent', r.message);
      return;
    }
    case 'settle': return runOrderTx(ctx, (tx, emit) => settleOrder(tx, oid, {}, actor, emit));
    case 'confirm': return runOrderTx(ctx, (tx, emit) => confirmOrder(tx, oid, actor, emit));
    case 'pack': {
      const courier = b.courier ?? (await ctx.settings.get('couriers')).default;
      if (courier !== 'manual') await courierReady(ctx, courier); // not packed for a courier that can't take it
      const pid = await runOrderTx(ctx, (tx, emit) => createParcel(tx, ctx, oid, { courier }, actor, emit));
      // Packed either way; a failed booking leaves it in Packed to book again (and says so).
      if (courier !== 'manual') {
        await bookParcel(ctx, pid, courier, actor).catch((e: Error & { code?: string }) => {
          throw conflict(e.code ?? 'booking_failed', `Packed, but the booking failed: ${e.message}. It's in Packed: book it again from there.`);
        });
      }
      return;
    }
    case 'book': {
      const courier = b.courier ?? (await ctx.settings.get('couriers')).default;
      if (courier === 'manual') throw badRequest('no_courier', 'Choose a courier');
      for (const p of await openParcels('packed')) await bookParcel(ctx, p.id, courier, actor);
      return;
    }
    // Dispatched: what's packed leaves. Straight from "to pack", it's packed first (own delivery), in the same step.
    case 'ship': return runOrderTx(ctx, async (tx, emit) => {
      const { state } = await loadState(tx, oid);
      if (state.status === 'confirmed' && [...remainingToFulfil(state).values()].some((n) => n > 0)) {
        await createParcel(tx, ctx, oid, { courier: 'manual' }, actor, emit);
      }
      const packed = (await tx.query<{ id: string }>(`SELECT id FROM fulfillments WHERE order_id = $1 AND status = 'packed'`, [oid])).rows;
      if (!packed.length) throw conflict('nothing_to_ship', 'Nothing is packed to dispatch');
      for (const p of packed) await parcelAction(tx, p.id, 'ship', {}, actor, emit);
    });
    case 'deliver':
      for (const p of [...await openParcels('shipped'), ...await openParcels('packed')]) await runOrderTx(ctx, (tx, emit) => parcelAction(tx, p.id, 'deliver', {}, actor, emit));
      return;
    case 'cancel': return runOrderTx(ctx, (tx, emit) => cancelOrder(tx, oid, { reason: b.reason ?? null, refund_later: true }, actor, emit));
    case 'hold': return runOrderTx(ctx, (tx, emit) => setHold(tx, oid, true, b.reason ?? null, actor, emit));
    case 'release_hold': return runOrderTx(ctx, (tx, emit) => setHold(tx, oid, false, null, actor, emit));
    case 'note': {
      if (!b.text) throw badRequest('missing_text');
      return runOrderTx(ctx, (tx, emit) => addNote(tx, oid, b.text!, actor, emit));
    }
    case 'flag': {
      if (!b.flag) throw badRequest('missing_flag');
      return runOrderTx(ctx, (tx, emit) => addFlag(tx, oid, b.flag!, actor, emit).then(() => undefined));
    }
    // Each order's latest step undone.
    case 'revert': return runOrderTx(ctx, async (tx, emit) => {
      const mark = b.marks?.[oid];
      if (mark === undefined) return void await revertLast(tx, oid, actor, emit, { canRefund });
      // Down to the mark: every step after it, in one go (undone whole, or not at all); never a step from before it.
      if (((await lastStep(tx, oid))?.id ?? 0) <= mark) throw conflict('nothing_to_revert', 'Nothing it did is left to revert');
      while (((await lastStep(tx, oid))?.id ?? 0) > mark) await revertLast(tx, oid, actor, emit, { canRefund });
    });
    case 'resolve_flags': {
      const flags = (await ctx.db.query<{ id: string }>(`SELECT id FROM order_flags WHERE order_id = $1 AND status = 'open'`, [oid])).rows;
      for (const f of flags) await runOrderTx(ctx, (tx, emit) => resolveFlag(tx, f.id, true, b.text?.trim() || 'Resolved', actor, emit));
    }
  }
}
