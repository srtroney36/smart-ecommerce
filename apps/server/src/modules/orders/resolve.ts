// Resolving a flagged order: clear its flags and say how it ended. The common cases first.
//   not received     with the courier, and the customer didn't take it: didn't receive it (says they never ordered),
//                    or refused at the door (paying something, or nothing). It comes back ("Coming back"); received,
//                    its condition is asked (back on the shelf, or written off as damaged) and the order is cancelled.
//                    What they paid at the door (and any advance) is kept; the trip is the loss.
//   take back        damaged or the wrong product (or they changed their mind): items come back (their condition asked
//                    when they arrive), are exchanged (a replacement order, linked both ways, free when it's our
//                    fault), and/or money goes back; or they keep it and are compensated. A wrong product sent is put
//                    right on the shelf (what they got left it, what they ordered didn't).
//   mark resolved    back to work: it carries on in its stage, marked "Issue solved"
//   handled          we handled it ourselves: delivered (its cost, the money collected) or brought back (its cost, its
//                    condition; the order is cancelled)
//   cancel           cancelled (still with the courier: it comes back first, cancelled when received) · delete
import type { Ctx } from '../../context.ts';
import type { Tx } from '../../db/pool.ts';
import { badRequest, conflict } from '../../lib/errors.ts';
import type { Actor } from '../../http.ts';
import {
  addEvent, cancelOrder, giveBack, confirmOrder, createOrder, createParcel, createReturn, deleteOrder, loadState, parcelAction, recordPayment, recordRefund, recordWrongItems, refresh,
  resolveFlag, setHold, setProduction, settleOrder, type Damaged, type NewOrder, type NewOrderItem,
} from './service.ts';
import { guard, isProductionType, outstanding, refundable, remainingToFulfil } from './state.ts';

type Emit = Parameters<typeof cancelOrder>[4];
type Money = { amount: number; method: string };
type Line = { order_item_id: string; quantity: number; sent_variant_id?: string | null };

export type TakeBack = {
  outcome: 'take_back'; note?: string | null;
  kind: 'wrong_item' | 'damaged' | 'unwanted' | 'exchange';
  items: Line[]; // what comes back, sent back or exchanged (none: they keep it); a wrong item: what they really got
  kept_wrong?: { order_item_id: string; quantity: number; sent_variant_id: string }[]; // wrong items they keep
  damaged?: Damaged; // already back: what came back damaged
  write_off?: boolean; // written off as a loss when it arrives
  received?: boolean; // already back with us
  return_cost?: number; customer_pays?: number; // the trip back: what it costs us, what they pay toward it
  // Still at the door (the courier hasn't delivered it): they take what they keep, paying the courier this much.
  at_door?: { collected: number } | null;
  remedy?: 'replace' | 'refund' | 'none'; // older callers; now a replacement and money back can go together
  // A replacement order: exchanged items (the old ones come back) and resent ones (they keep the old one), each line
  // naming the item it replaces, so the product's journey can be followed.
  replacement?: { items: (NewOrderItem & { replaces_item_id?: string | null })[]; free: boolean; delivery_charge: number } | null;
  compensation?: Money | null; // money for what they keep (damaged, late …), given now
  refund?: (Money & { when: 'now' | 'on_receipt' }) | null; // money back: off what they owe first, the rest refunded
  waive?: number; // what's still owed after this, let go
};
export type Resolution =
  | { outcome: 'return'; note?: string | null }
  | { outcome: 'cancel'; note?: string | null }
  | { outcome: 'delete'; note?: string | null }
  | { outcome: 'delivered'; note?: string | null; delivery_cost: number; payment?: Money | null }
  | { outcome: 'handled'; note?: string | null; how: 'delivered' | 'returned'; cost: number; payment?: Money | null; damaged?: Damaged }
  | { outcome: 'send_back'; note?: string | null; reason: 'refused' | 'denied' | 'cancelled'; paid?: Money | null; block?: boolean; keep_advance?: boolean }
  | TakeBack
  | { outcome: 'compensate'; note?: string | null; amount: number; method: string };

const KIND = { wrong_item: 'Wrong item sent', damaged: 'Arrived damaged', unwanted: 'Customer return', exchange: 'Exchange asked for' } as const;

export async function resolveOrder(ctx: Ctx, tx: Tx, id: string, r: Resolution, actor: Actor, emit: Emit) {
  const flags = (await tx.query<{ id: string }>(`SELECT id FROM order_flags WHERE order_id = $1 AND status = 'open'`, [id])).rows;
  let said = '';
  switch (r.outcome) {
    case 'return': said = 'Resolved'; break;
    case 'cancel': said = await cancelIt(tx, id, r, actor, emit); break;
    case 'delete': said = 'Deleted'; break;
    case 'delivered': said = 'Delivered by us'; await deliverDirectly(ctx, tx, id, { outcome: 'delivered', delivery_cost: r.delivery_cost, payment: r.payment, note: r.note }, actor, emit); break;
    case 'handled': said = r.how === 'delivered'
      ? (await deliverDirectly(ctx, tx, id, { outcome: 'delivered', delivery_cost: r.cost, payment: r.payment, note: r.note }, actor, emit), 'Delivered by us')
      : await broughtBack(tx, id, r, actor, emit); break;
    case 'send_back': said = await sendBack(tx, id, r, actor, emit); break;
    case 'take_back': said = await takeBack(tx, id, r, actor, emit); break;
    case 'compensate': said = await compensate(tx, id, r, actor, emit); break;
  }
  const note = `${said}${r.note?.trim() ? `: ${r.note.trim()}` : ''}`;
  for (const f of flags) await resolveFlag(tx, f.id, true, note, actor, emit);
  if (r.outcome === 'delete') await deleteOrder(tx, id, actor);
  return note;
}

// Cancelled. Still with the courier, it can't be cancelled yet: it comes back first, and is cancelled when received.
async function cancelIt(tx: Tx, id: string, r: { note?: string | null }, actor: Actor, emit: Emit) {
  const { state } = await loadState(tx, id);
  if (state.parcels.some((p) => p.status === 'delivered')) throw conflict('delivered', 'It was delivered: take it back with Return or exchange instead');
  if (state.parcels.some((p) => p.status === 'shipped')) return sendBack(tx, id, { outcome: 'send_back', reason: 'cancelled', note: r.note }, actor, emit);
  await cancelOrder(tx, id, { reason: r.note?.trim() || 'Resolved from a flag', refund_later: true, flag_note: `Cancelled${r.note?.trim() ? `: ${r.note.trim()}` : ''}` }, actor, emit);
  return 'Cancelled';
}

// We brought it back ourselves (our own delivery that didn't go through): the trip's cost, the goods back on the shelf
// (what's damaged written off), the order cancelled and settled.
async function broughtBack(tx: Tx, id: string, r: Extract<Resolution, { outcome: 'handled' }>, actor: Actor, emit: Emit) {
  const { state } = await loadState(tx, id);
  if (state.status !== 'pending' && state.status !== 'confirmed') throw conflict('not_open', 'Only an open order can be brought back');
  if (state.parcels.some((p) => p.status === 'delivered')) throw conflict('delivered', 'It was delivered: take it back with Return or exchange instead');
  const out = state.parcels.filter((p) => p.status === 'shipped');
  const why = r.note?.trim() || 'Brought back by us';
  if (!out.length) {
    // It never left: nothing to bring back, it's simply cancelled.
    await cancelOrder(tx, id, { reason: why, refund_later: true }, actor, emit);
    return 'Cancelled (it hadn\'t gone out)';
  }
  await tx.query('UPDATE fulfillments SET courier_fee = CASE WHEN id = $2 THEN $3 ELSE 0 END WHERE id = ANY($1)', [out.map((p) => p.id), out[0].id, r.cost]);
  for (const p of out) {
    await parcelAction(tx, p.id, 'mark_returning', { reason: why }, actor, emit);
    const lines = p.items.map((i) => i.order_item_id);
    const damaged = Array.isArray(r.damaged) ? r.damaged.filter((d) => lines.includes(d.order_item_id)) : r.damaged;
    await parcelAction(tx, p.id, 'receive_return', { then: 'cancel', reason: why, damaged }, actor, emit);
  }
  await settleOrder(tx, id, {}, actor, emit);
  return 'Brought back by us';
}

// The shop took it to the customer itself: whatever isn't packed yet goes in a parcel of its own, every parcel is
// delivered (the money is recorded as collected here, not by a courier), the delivery cost is the order's courier
// charge, and the order is settled.
async function deliverDirectly(ctx: Ctx, tx: Tx, id: string, r: Extract<Resolution, { outcome: 'delivered' }>, actor: Actor, emit: Emit) {
  let { row, state } = await loadState(tx, id);
  if (state.status !== 'pending' && state.status !== 'confirmed') throw conflict('not_open', 'Only an open order can be delivered');
  if (state.parcels.some((p) => p.status === 'returning')) throw conflict('coming_back', 'A parcel is on its way back: mark it received (and send it again) first');
  if (state.on_hold) await setHold(tx, id, false, null, actor, emit);
  if (state.status === 'pending') await confirmOrder(tx, id, actor, emit); // takes the stock (refused if it isn't there)
  if (isProductionType(row.order_type) && row.production_status !== 'ready') await setProduction(tx, id, 'ready', {}, actor, emit);
  ({ row, state } = await loadState(tx, id));
  let costOn: string | null = null;
  if ([...remainingToFulfil(state).values()].some((n) => n > 0)) {
    costOn = await createParcel(tx, ctx, id, { courier: 'manual', courier_fee: r.delivery_cost, cod_amount: 0, note: 'Delivered directly' }, actor, emit);
  }
  const live = (await tx.query<{ id: string }>(`SELECT id FROM fulfillments WHERE order_id = $1 AND status IN ('packed', 'shipped') ORDER BY created_at`, [id])).rows;
  if (!live.length) throw conflict('nothing_to_deliver', 'Nothing is left to deliver on this order');
  if (!costOn) {
    costOn = live[0].id;
    await tx.query('UPDATE fulfillments SET courier_fee = $2 WHERE id = $1', [costOn, r.delivery_cost]);
  }
  await tx.query('UPDATE fulfillments SET cod_amount = 0 WHERE id = ANY($1)', [live.map((p) => p.id)]);
  for (const p of live) await parcelAction(tx, p.id, 'deliver', {}, actor, emit);
  if (r.payment && r.payment.amount > 0) await recordPayment(tx, id, { amount: r.payment.amount, method: r.payment.method, note: 'Collected on direct delivery' }, actor, emit);
  await settleOrder(tx, id, {}, actor, emit);
}

// Not delivered after all: every parcel with the courier comes back (one still on the shelf is simply unpacked).
async function sendBack(tx: Tx, id: string, r: Extract<Resolution, { outcome: 'send_back' }>, actor: Actor, emit: Emit) {
  const { row, state } = await loadState(tx, id);
  if (state.status === 'cancelled') throw conflict('not_open', 'The order is already cancelled');
  // What's still with the courier comes back; what was delivered is a return (take back), with its own money rules.
  const out = state.parcels.filter((p) => p.status === 'shipped');
  if (!out.length) {
    if (state.parcels.some((p) => p.status === 'delivered')) throw conflict('delivered', 'It was delivered: take it back with Return or exchange instead');
    throw conflict('not_shipped', 'Nothing has gone out yet: cancel the order instead');
  }
  const why = r.reason === 'denied' ? 'Didn\'t receive it' : r.reason === 'cancelled' ? 'Cancelled while with the courier' : 'Refused at the door';
  for (const p of out) await parcelAction(tx, p.id, 'mark_returning', { reason: why }, actor, emit);
  for (const p of state.parcels.filter((x) => x.status === 'packed')) await parcelAction(tx, p.id, 'cancel', {}, actor, emit);
  // What they paid at the door (up to what was owed) is recorded, and kept.
  const kept = r.paid && r.paid.amount > 0 ? Math.min(r.paid.amount, outstanding(state)) : 0;
  if (r.paid && r.paid.amount > outstanding(state)) throw badRequest('invalid_amount', `They owed ৳${outstanding(state)}: enter up to that`);
  if (kept > 0) {
    await recordPayment(tx, id, { amount: kept, method: r.paid!.method, note: 'Paid at the door before refusing (kept)' }, actor, emit);
    await tx.query('UPDATE orders SET kept_amount = kept_amount + $2 WHERE id = $1', [id, kept]);
  }
  // Paid up front (an advance, usually the delivery charge): kept too, unless they're to get it back.
  // (Only when none of it was delivered: cash collected for a delivered part isn't an advance.)
  const advance = r.keep_advance === false || state.parcels.some((p) => p.status === 'delivered') ? 0 : refundable(state);
  if (advance > 0) await tx.query('UPDATE orders SET kept_amount = kept_amount + $2 WHERE id = $1', [id, advance]);
  const paid = kept > 0 ? { amount: kept } : null;
  if (r.block && row.customer_id) {
    await tx.query(`UPDATE customers SET is_blocked = true, blocked_reason = COALESCE(blocked_reason, $2), updated_at = now() WHERE id = $1`,
      [row.customer_id, `${why} (order #${row.display_id})`]);
  }
  await addEvent(tx, id, 'sent_back', { reason: r.reason, kept: paid?.amount ?? 0, advance_kept: advance, blocked: !!(r.block && row.customer_id) }, actor);
  await refresh(tx, id, emit, actor);
  const upFront = refundable(state);
  return `${why}: coming back${paid ? `, ৳${paid.amount} paid and kept` : r.reason === 'refused' ? ', nothing paid' : ''}${advance > 0 ? ` · ৳${advance} advance kept` : upFront > 0 ? ` · ৳${upFront} advance to refund` : ''}${r.block ? ' · number blocked' : ''}`;
}

// Delivered goods (or at the door): a return, an exchange, or both. Some items can stay, some come back, some are
// exchanged for the same product in better shape, another colour or size, or another product.
async function takeBack(tx: Tx, id: string, r: TakeBack, actor: Actor, emit: Emit) {
  let { row, state } = await loadState(tx, id);
  // At the door: the courier hands over what they keep and collects what they pay; the parcel counts as delivered,
  // and what they hand back comes back to us like any return.
  if (r.at_door) {
    const shipped = state.parcels.filter((p) => p.status === 'shipped');
    if (!shipped.length) throw conflict('not_at_door', 'No parcel is with the courier');
    for (const [k, p] of shipped.entries()) {
      await tx.query('UPDATE fulfillments SET cod_amount = $2 WHERE id = $1', [p.id, k === 0 ? Math.max(0, r.at_door.collected) : 0]);
      await parcelAction(tx, p.id, 'deliver', {}, actor, emit);
    }
    ({ row, state } = await loadState(tx, id));
  }
  const no = guard(state, 'create_return');
  if (no) throw conflict(no.code, no.message);
  const fault = r.kind === 'unwanted' || r.kind === 'exchange' ? 'customer' : 'shop';
  const lines = r.items.filter((l) => l.quantity > 0);
  const none = r.remedy === 'none';
  const refund = !none && r.refund && r.refund.amount > 0 ? r.refund : null;
  const comp = !none && r.compensation && r.compensation.amount > 0 ? r.compensation : null;
  const replacing = !none && !!r.replacement?.items?.length;
  if (!lines.length && !refund && !comp && !replacing && !r.kept_wrong?.length) throw badRequest('nothing_to_do', 'Choose what comes back, or a replacement or money back');
  const giving = (refund?.amount ?? 0) + (comp?.amount ?? 0);
  if (giving > refundable(state) + outstanding(state)) {
    throw conflict('over_refund', `They've paid ৳${refundable(state)} and owe ৳${outstanding(state)}: give back up to the sum of those`);
  }
  // A replacement line names an item of this order.
  for (const it of r.replacement?.items ?? []) {
    if (it.replaces_item_id && !state.items.some((i) => i.id === it.replaces_item_id)) throw badRequest('unknown_item', 'A replacement names an item that isn\'t on this order');
  }
  const later = refund && refund.when === 'on_receipt' && lines.length && !r.received ? refund : null;

  // A wrong product sent: the shelf first follows what really left it (for what comes back and what they keep).
  const wrong = r.kind === 'wrong_item' ? [...lines, ...(r.kept_wrong ?? [])].filter((l): l is Line & { sent_variant_id: string } => !!l.sent_variant_id) : [];
  await recordWrongItems(tx, id, wrong.map((l) => ({ order_item_id: l.order_item_id, quantity: l.quantity, sent_variant_id: l.sent_variant_id })), actor);

  let rid: string | null = null;
  if (lines.length) {
    rid = await createReturn(tx, id, {
      items: lines.map((l) => ({ order_item_id: l.order_item_id, quantity: l.quantity, ...(l.sent_variant_id ? { variant_id: l.sent_variant_id } : {}) })),
      fault, kind: r.kind, reason: KIND[r.kind], note: r.note ?? null, write_off: !!r.write_off, receive_now: !!r.received, damaged: r.damaged ?? !!r.write_off,
      return_shipping_cost: r.return_cost ?? 0, customer_paid: r.customer_pays ?? 0, refund_on_receipt: later,
    }, actor, emit);
  }
  // (What they pay toward the trip back is kept on the return: it offsets the trip's cost in the order's profit.)
  let back: { credit: number; refunded: number } | null = null;
  if (refund && !later) back = await giveBack(tx, id, refund.amount, refund.method, lines.length ? 'Refund for returned goods' : 'Money back', actor, emit);
  let compensated: { credit: number; refunded: number } | null = null;
  if (comp) compensated = await giveBack(tx, id, comp.amount, comp.method, 'Compensation (they keep it)', actor, emit);
  if (r.waive && r.waive > 0) {
    const { state: s2 } = await loadState(tx, id);
    const w = Math.min(r.waive, outstanding(s2));
    if (w > 0) {
      await tx.query('UPDATE orders SET discount_total = discount_total + $2, total = GREATEST(0, total - $2) WHERE id = $1', [id, w]);
      await addEvent(tx, id, 'credited', { amount: w, note: 'Let go' }, actor);
    }
  }

  let repl: { id: string; display_id: number } | null = null;
  if (replacing) {
    const items = r.replacement!.items;
    const alt = (row as unknown as { customer_alt_phone: string | null }).customer_alt_phone;
    repl = await createOrder(tx, {
      status: 'confirmed', source: row.source as NewOrder['source'], created_via: 'staff',
      customer: { name: row.customer_name, phone: row.customer_phone, email: row.customer_email, alt_phone: alt },
      shipping: { address: row.shipping_address, area: row.shipping_area, district: row.shipping_district },
      payment_method: 'cod', items: r.replacement!.free ? items.map((i) => ({ ...i, unit_price: 0 })) : items,
      shipping_total: r.replacement!.delivery_charge ?? 0,
      customer_note: `Exchange for order #${row.display_id}${r.note?.trim() ? `: ${r.note.trim()}` : ''}`, replaces_order_id: id,
    }, actor, emit);
    if (rid) await tx.query('UPDATE order_returns SET replacement_order_id = $2 WHERE id = $1', [rid, repl.id]);
    // Each replacement line names the item it replaces (lines keep their order as positions).
    for (const [k, it] of items.entries()) {
      if (it.replaces_item_id) await tx.query('UPDATE order_items SET replaces_item_id = $3 WHERE order_id = $1 AND position = $2', [repl.id, k, it.replaces_item_id]);
    }
    await addEvent(tx, id, 'exchanged', { replacement: repl.id, replacement_display_id: repl.display_id, fault, return: rid }, actor);
  }
  await refresh(tx, id, emit, actor);
  const units = lines.reduce((s, l) => s + l.quantity, 0);
  return [KIND[r.kind], r.at_door ? `at the door, ৳${r.at_door.collected} collected` : '',
    units ? `${units} unit${units > 1 ? 's' : ''} ${r.received ? 'back' : 'coming back'}${r.write_off ? ' (written off)' : ''}` : 'they keep it',
    repl ? `replacement #${repl.display_id}` : '',
    later ? `৳${later.amount} back when it's returned` : back ? [back.credit ? `৳${back.credit} off what they owe` : '', back.refunded ? `৳${back.refunded} refunded` : ''].filter(Boolean).join(', ') : '',
    compensated ? `৳${comp!.amount} compensation` : '',
  ].filter(Boolean).join(' · ');
}

// They keep it; money goes back: refunded from what they paid, else taken off what they still owe.
async function compensate(tx: Tx, id: string, r: Extract<Resolution, { outcome: 'compensate' }>, actor: Actor, emit: Emit) {
  const { state } = await loadState(tx, id);
  if (!(r.amount > 0)) throw badRequest('invalid_amount', 'Enter the amount');
  if (r.amount > refundable(state) + outstanding(state)) throw conflict('over_refund', `They've paid ৳${refundable(state)} and owe ৳${outstanding(state)}: compensate up to the sum of those`);
  const b = await giveBack(tx, id, r.amount, r.method, 'Compensation (they keep the goods)', actor, emit);
  return `Compensated ৳${r.amount}${b.credit ? `, ৳${b.credit} off what they owe` : ''}${b.refunded ? `, ৳${b.refunded} refunded` : ''}`;
}
