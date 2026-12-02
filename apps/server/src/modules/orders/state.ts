// The order rules, pure: no database, no clock, so every transition and guard is table-testable.
// service.ts loads an order into an OrderState, asks here whether an action is allowed, writes, then calls derive()
// — the ONE place payment, fulfilment and return status and the items' progress are computed — and stores it.
//
// Two rules carried over from the systems this replaces:
//   1. Never store a second copy of the truth. Payment status comes from the transactions, fulfilment status from
//      the parcels, return status from the units received back. Staff move only orders.status (and hold /
//      production), and every derived figure is recomputed after every change.
//   2. A status change performs the real action. Shipping a parcel takes the stock out; delivering it records the
//      cash the courier collects; receiving a returned parcel puts the stock back.

export const ORDER_STATUSES = ['draft', 'pending', 'confirmed', 'completed', 'cancelled'] as const;
export const PAYMENT_STATUSES = ['not_paid', 'awaiting', 'partially_paid', 'paid', 'partially_refunded', 'refunded', 'refund_due'] as const;
export const FULFILLMENT_STATUSES = ['not_fulfilled', 'partially_fulfilled', 'fulfilled', 'partially_shipped', 'shipped',
  'partially_delivered', 'delivered', 'returned', 'cancelled'] as const;
export const PARCEL_STATUSES = ['packed', 'shipped', 'delivered', 'returning', 'returned', 'cancelled'] as const;
export const ORDER_TYPES = ['ready_stock', 'pre_order', 'custom', 'mixed'] as const;
export const SOURCES = ['website', 'webchat', 'messenger', 'instagram', 'whatsapp', 'facebook', 'tiktok', 'phone', 'walk_in', 'other'] as const;
export const PAYMENT_METHODS = ['cod', 'sslcommerz', 'bkash', 'bank', 'cash', 'other'] as const;
export const TRANSACTION_METHODS = ['cod', 'sslcommerz', 'bkash', 'nagad', 'bank', 'cash', 'card', 'other'] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export type FulfillmentStatus = (typeof FULFILLMENT_STATUSES)[number];
export type ParcelStatus = (typeof PARCEL_STATUSES)[number];
export type OrderType = (typeof ORDER_TYPES)[number];

export type ParcelRow = { id: string; status: ParcelStatus; items: { order_item_id: string; quantity: number }[] };
// dropped_quantity: units taken off the order (came back undelivered, not to be sent again); not to pack nor charge.
export type ItemRow = { id: string; quantity: number; unit_price: number; returned_quantity: number; variant_id: string | null; dropped_quantity?: number };
const wanted = (i: Pick<ItemRow, 'quantity' | 'dropped_quantity'>) => i.quantity - (i.dropped_quantity ?? 0);
export type TxnRow = { kind: 'payment' | 'refund'; amount: number };

export type OrderState = {
  status: OrderStatus;
  order_type: OrderType;
  production_status: 'in_production' | 'ready' | null;
  payment_method: string;
  on_hold: boolean;
  total: number;
  items: ItemRow[];
  parcels: ParcelRow[];
  txns: TxnRow[];
  // Money kept on an order that didn't go through (paid at the door before a refusal): not owed back.
  kept_amount?: number;
};

const r2 = (n: number) => Math.round(n * 100) / 100;

// ---------- money ----------

export function moneyOf(txns: TxnRow[]) {
  let paid = 0;
  let refunded = 0;
  for (const t of txns) (t.kind === 'payment' ? (paid += t.amount) : (refunded += t.amount));
  return { paid_total: r2(paid), refunded_total: r2(refunded) };
}
export const netPaid = (o: Pick<OrderState, 'txns'>) => { const m = moneyOf(o.txns); return r2(m.paid_total - m.refunded_total); };
// What the customer still owes (never negative). A cancelled order owes nothing.
export const outstanding = (o: Pick<OrderState, 'status' | 'total' | 'txns'>) => (o.status === 'cancelled' ? 0 : Math.max(0, r2(o.total - netPaid(o))));
export const refundable = (o: Pick<OrderState, 'txns' | 'kept_amount'>) => Math.max(0, r2(netPaid(o) - (o.kept_amount ?? 0)));

// ---------- parcels and items ----------

const LIVE: ParcelStatus[] = ['packed', 'shipped', 'delivered'];
export const isLive = (p: Pick<ParcelRow, 'status'>) => LIVE.includes(p.status);

export type ItemProgress = { fulfilled_quantity: number; shipped_quantity: number; delivered_quantity: number };

// Per item: units in live parcels, how many of those left, how many arrived. Units in a parcel that came back
// (returning / returned) or was cancelled count for nothing, so they can go out again in a new parcel (a rebook).
export function itemProgress(items: Pick<ItemRow, 'id'>[], parcels: ParcelRow[]): Map<string, ItemProgress> {
  const out = new Map(items.map((i) => [i.id, { fulfilled_quantity: 0, shipped_quantity: 0, delivered_quantity: 0 }]));
  for (const p of parcels) {
    if (!isLive(p)) continue;
    for (const pi of p.items) {
      const x = out.get(pi.order_item_id);
      if (!x) continue;
      x.fulfilled_quantity += pi.quantity;
      if (p.status !== 'packed') x.shipped_quantity += pi.quantity;
      if (p.status === 'delivered') x.delivered_quantity += pi.quantity;
    }
  }
  return out;
}

export function remainingToFulfil(o: Pick<OrderState, 'items' | 'parcels'>): Map<string, number> {
  const p = itemProgress(o.items, o.parcels);
  return new Map(o.items.map((i) => [i.id, Math.max(0, wanted(i) - p.get(i.id)!.fulfilled_quantity)]));
}
export const allRemaining = (o: Pick<OrderState, 'items' | 'parcels'>) =>
  [...remainingToFulfil(o)].filter(([, n]) => n > 0).map(([order_item_id, quantity]) => ({ order_item_id, quantity }));

export function deriveFulfillmentStatus(o: Pick<OrderState, 'status' | 'items' | 'parcels'>): FulfillmentStatus {
  if (o.status === 'cancelled') return 'cancelled';
  const live = o.parcels.filter(isLive);
  if (!live.length) return o.parcels.some((p) => p.status === 'returning' || p.status === 'returned') ? 'returned' : 'not_fulfilled';
  const prog = itemProgress(o.items, o.parcels);
  const allIn = o.items.length > 0 && o.items.every((i) => prog.get(i.id)!.fulfilled_quantity >= wanted(i));
  const states = live.map((p) => p.status);
  const every = (s: ParcelStatus) => allIn && states.every((x) => x === s);
  if (states.includes('delivered')) return every('delivered') ? 'delivered' : 'partially_delivered';
  if (states.includes('shipped')) return states.every((x) => x === 'shipped' || x === 'delivered') && allIn ? 'shipped' : 'partially_shipped';
  return allIn ? 'fulfilled' : 'partially_fulfilled';
}

export function derivePaymentStatus(o: Pick<OrderState, 'status' | 'payment_method' | 'total' | 'txns' | 'kept_amount'>): PaymentStatus {
  const { paid_total, refunded_total } = moneyOf(o.txns);
  const net = r2(paid_total - refunded_total);
  if (o.status === 'cancelled') {
    // What they paid at the door and we keep is ours; only more than that is owed back.
    if (net > (o.kept_amount ?? 0)) return 'refund_due';
    if (net > 0) return 'paid';
    return refunded_total > 0 ? 'refunded' : 'not_paid';
  }
  if (refunded_total > 0) return net <= 0 ? 'refunded' : 'partially_refunded';
  if (paid_total > 0) return paid_total >= o.total ? 'paid' : 'partially_paid';
  if (o.total <= 0 && o.status !== 'draft') return 'paid'; // nothing to pay (a free replacement)
  if (o.status === 'draft') return 'not_paid';
  // Cash on delivery: the money is expected from the courier.
  return o.payment_method === 'cod' && o.total > 0 ? 'awaiting' : 'not_paid';
}

export function deriveReturnStatus(o: Pick<OrderState, 'items' | 'parcels'>): 'partially_returned' | 'returned' | null {
  const back = o.items.reduce((n, i) => n + i.returned_quantity, 0);
  if (back <= 0) return null;
  const prog = itemProgress(o.items, o.parcels);
  const delivered = o.items.reduce((n, i) => n + prog.get(i.id)!.delivered_quantity, 0);
  return back >= delivered ? 'returned' : 'partially_returned';
}

export type Derived = {
  status: OrderStatus; payment_status: PaymentStatus; fulfillment_status: FulfillmentStatus;
  return_status: 'partially_returned' | 'returned' | null; paid_total: number; refunded_total: number;
  items: Map<string, ItemProgress>; auto_completed: boolean;
};

// An open order that is delivered and fully paid completes on its own.
export function derive(o: OrderState): Derived {
  const fulfillment_status = deriveFulfillmentStatus(o);
  const auto = (o.status === 'pending' || o.status === 'confirmed') && fulfillment_status === 'delivered' && outstanding(o) === 0;
  const status: OrderStatus = auto ? 'completed' : o.status;
  return {
    status,
    payment_status: derivePaymentStatus({ ...o, status }),
    fulfillment_status,
    return_status: deriveReturnStatus(o),
    ...moneyOf(o.txns),
    items: itemProgress(o.items, o.parcels),
    auto_completed: auto,
  };
}

// ---------- actions and guards ----------

export const ORDER_ACTIONS = ['place', 'confirm', 'cancel', 'complete', 'hold', 'release_hold', 'start_production', 'production_ready',
  'edit_items', 'correct_items', 'edit_contact', 'record_payment', 'record_refund', 'create_parcel', 'create_return'] as const;
export type OrderAction = (typeof ORDER_ACTIONS)[number];
export const PARCEL_ACTIONS = ['ship', 'deliver', 'mark_returning', 'receive_return', 'cancel'] as const;
export type ParcelAction = (typeof PARCEL_ACTIONS)[number];

export type Refusal = { code: string; message: string };
const no = (code: string, message: string): Refusal => ({ code, message });
const bad = (action: string, status: string) => no('invalid_transition', `Can't ${action.replace(/_/g, ' ')} an order that is ${status}`);
const open = (s: OrderStatus) => s === 'pending' || s === 'confirmed';
// Made for the order (all of it, or the custom pieces of a mixed order): goes through production before packing.
export const isProductionType = (t: OrderType) => t === 'pre_order' || t === 'custom' || t === 'mixed';
// Takes units off the shelf: ready stock, and the ready-stock items of a mixed order (lines with a product variant).
export const holdsStock = (t: OrderType) => t === 'ready_stock' || t === 'mixed';

export function guard(o: OrderState, action: OrderAction): Refusal | null {
  const anyParcel = o.parcels.some((p) => p.status !== 'cancelled');
  switch (action) {
    case 'place':
      if (o.status !== 'draft') return bad(action, o.status);
      return o.items.length ? null : no('no_items', 'The order has no items');
    case 'confirm':
      return o.status === 'pending' ? null : bad(action, o.status);
    case 'cancel':
      if (o.status === 'completed' || o.status === 'cancelled') return bad(action, o.status);
      // A parcel on the road must come back (or be called back) before the order can be cancelled.
      if (o.parcels.some((p) => p.status === 'shipped' || p.status === 'returning')) return no('parcel_on_road', 'A parcel is with the courier. Mark it returned (or cancel the parcel) first.');
      // Delivered goods are with the customer: cancelling wouldn't bring them (or the stock) back.
      return o.parcels.some((p) => p.status === 'delivered') ? no('delivered', 'It was delivered: take it back with Return or exchange, or mark it completed') : null;
    case 'complete':
      if (!open(o.status)) return bad(action, o.status);
      return deriveFulfillmentStatus(o) === 'delivered' ? null : no('not_delivered', 'Only a delivered order can be completed');
    case 'hold':
      if (!open(o.status) && o.status !== 'draft') return bad(action, o.status);
      return o.on_hold ? no('already_on_hold', 'The order is already on hold') : null;
    case 'release_hold':
      return o.on_hold ? null : no('not_on_hold', 'The order is not on hold');
    case 'start_production':
      if (o.status !== 'confirmed') return bad(action, o.status);
      if (!isProductionType(o.order_type)) return no('not_production', 'Only pre-orders, custom and mixed orders are produced');
      return o.production_status === null ? null : no('already_started', 'Production has already started');
    case 'production_ready':
      if (o.status !== 'confirmed') return bad(action, o.status);
      if (!isProductionType(o.order_type)) return no('not_production', 'Only pre-orders, custom and mixed orders are produced');
      return o.production_status === 'ready' ? no('already_ready', 'Already marked ready') : null;
    // Items, the kind and the charges (everything that moves the total): until it's packed. Confirmed orders too; a
    // line the shelf can't cover sends it back to "to confirm".
    case 'edit_items':
      if (o.status === 'cancelled' || o.status === 'completed') return no('items_locked', `The order is ${o.status}: its items and charges can't change`);
      return anyParcel ? no('items_locked', 'It\'s packed: unpack it to change the items or charges') : null;
    // A delivered order's items, corrected (we entered the wrong one): the stock moves to match what was really sent.
    case 'correct_items': {
      if (o.status === 'cancelled') return no('items_locked', 'The order is cancelled: its items and charges can\'t change');
      const out = o.parcels.filter((p) => p.status !== 'cancelled');
      if (!out.length) return no('not_delivered', 'Nothing has gone out yet');
      if (out.some((p) => p.status === 'packed')) return no('items_locked', 'It\'s packed: unpack it to change the items or charges');
      if (out.some((p) => p.status === 'shipped')) return no('items_locked', 'It\'s with the courier: correct the items once it\'s delivered');
      if (out.some((p) => p.status !== 'delivered') || o.items.some((i) => i.returned_quantity > 0)) {
        return no('items_locked', 'Goods came back on this order: use Return or exchange instead');
      }
      return null;
    }
    // The customer, the addresses, the note, the channel: fixable on any order but a cancelled one.
    case 'edit_contact':
      return o.status === 'cancelled' ? bad(action, o.status) : null;
    case 'record_payment':
      if (o.status === 'cancelled') return bad(action, o.status);
      return outstanding(o) > 0 ? null : no('nothing_outstanding', 'Nothing is owed on this order');
    case 'record_refund':
      return refundable(o) > 0 ? null : no('nothing_to_refund', 'No money has been received to refund');
    case 'create_parcel':
      if (o.status !== 'confirmed') return o.status === 'pending' ? no('not_confirmed', 'Confirm the order before packing it') : bad('pack', o.status);
      if (o.on_hold) return no('on_hold', 'The order is on hold');
      if (isProductionType(o.order_type) && o.production_status !== 'ready') return no('not_produced', 'Mark production ready before packing');
      return [...remainingToFulfil(o).values()].some((n) => n > 0) ? null : no('nothing_to_pack', 'Every item is already in a parcel');
    case 'create_return':
      return o.parcels.some((p) => p.status === 'delivered') ? null : no('not_delivered', 'Returns are for delivered parcels; a refused parcel is marked returning instead');
  }
}

// byCourier: the courier reporting what already happened (picked up, delivered) is applied even on hold; staff can't
// send out an order that's on hold.
export function parcelGuard(o: OrderState, p: ParcelRow, action: ParcelAction, byCourier = false): Refusal | null {
  const bad2 = () => no('invalid_parcel_transition', `Can't ${action.replace(/_/g, ' ')} a parcel that is ${p.status}`);
  const held = !byCourier && o.on_hold ? no('on_hold', 'The order is on hold: release the hold first') : null;
  switch (action) {
    case 'ship': return p.status === 'packed' && open(o.status) ? held : bad2();
    // Handing over at the counter skips shipping.
    case 'deliver': return (p.status === 'packed' || p.status === 'shipped') && open(o.status) ? (p.status === 'packed' ? held : null) : bad2();
    case 'mark_returning': return p.status === 'shipped' || p.status === 'delivered' ? null : bad2();
    case 'receive_return': return p.status === 'returning' ? null : bad2();
    case 'cancel': return p.status === 'packed' ? null : bad2();
  }
}

export const allowedActions = (o: OrderState) => ORDER_ACTIONS.filter((a) => !guard(o, a));
export const allowedParcelActions = (o: OrderState, p: ParcelRow) => PARCEL_ACTIONS.filter((a) => !parcelGuard(o, p, a));

// ---------- the processing pipeline ----------

// Where an order waits, for the processing queue. One stage per order (the most urgent thing to do next).
export const STAGES = ['flagged', 'to_confirm', 'in_production', 'to_pack', 'to_ship', 'courier_booked', 'in_transit', 'delivered', 'returning', 'settled', 'closed'] as const;
export type Stage = (typeof STAGES)[number];
// Stages where an order still needs something from us (closed: cancelled before shipping, or completed by hand).
export const ACTIVE_STAGES: Stage[] = ['flagged', 'to_confirm', 'in_production', 'to_pack', 'to_ship', 'courier_booked', 'in_transit', 'delivered', 'returning'];

// Unallocated lines (taken without stock behind them), and whether the shelf can now cover all of them.
export const UNALLOCATED_SQL = `(SELECT count(*)::int FROM order_items i WHERE i.order_id = o.id AND NOT i.allocated)`;
export const STOCK_IN_SQL = `NOT EXISTS (SELECT 1 FROM order_items i JOIN variants v ON v.id = i.variant_id
  WHERE i.order_id = o.id AND NOT i.allocated AND v.manage_inventory AND v.stock_on_hand - v.stock_reserved < i.quantity)`;

// The same rule as SQL over the orders table (alias o), so lists filter and count in the database.
//   to_confirm (incl. unallocated) → (in_production) → to_pack → (to_ship: packed, no courier) → courier_booked
//   → in_transit → delivered → settled (the courier's actual charge entered)
//   returning: a parcel coming back, then (cancelled) waiting for its charge to be settled
const PARCEL = (status: string, extra = '') => `EXISTS (SELECT 1 FROM fulfillments f WHERE f.order_id = o.id AND f.status = '${status}'${extra})`;
// Goods a customer is sending back (a return or an exchange), not received yet.
const RETURN_OPEN = `EXISTS (SELECT 1 FROM order_returns r WHERE r.order_id = o.id AND r.status = 'requested')`;
// A flagged order keeps its stage (it shows there, marked, and in Issues until resolved); "flagged" is not a stage of
// its own any more, only a filter (FLAGGED_SQL).
export const FLAGGED_SQL = `EXISTS (SELECT 1 FROM order_flags fl WHERE fl.order_id = o.id AND fl.status = 'open')`;
export const STAGE_SQL = `CASE
  WHEN o.status <> 'draft' AND (${PARCEL('returning')} OR ${RETURN_OPEN}) THEN 'returning'
  WHEN o.status = 'pending' THEN 'to_confirm'
  WHEN o.settled_at IS NOT NULL THEN 'settled'
  WHEN o.status = 'confirmed' AND o.order_type <> 'ready_stock' AND COALESCE(o.production_status, '') <> 'ready'
    AND NOT EXISTS (SELECT 1 FROM fulfillments f WHERE f.order_id = o.id AND f.status IN ('packed', 'shipped', 'delivered')) THEN 'in_production'
  WHEN o.status = 'confirmed' AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id AND i.fulfilled_quantity < i.quantity - i.dropped_quantity) THEN 'to_pack'
  WHEN o.status = 'confirmed' AND ${PARCEL('packed', ' AND f.consignment_id IS NULL')} THEN 'to_ship'
  WHEN o.status = 'confirmed' AND ${PARCEL('packed')} THEN 'courier_booked'
  WHEN o.status = 'confirmed' AND ${PARCEL('shipped')} THEN 'in_transit'
  WHEN o.status IN ('confirmed', 'completed') AND ${PARCEL('delivered')} THEN 'delivered'
  WHEN o.status = 'cancelled' AND ${PARCEL('returned')} THEN 'returning'
  ELSE 'closed' END`;

// Since when the order has waited in its stage (for "oldest waiting" and the cards' age).
export const WAITING_SINCE_SQL = `CASE
  WHEN o.status = 'pending' THEN o.placed_at
  WHEN EXISTS (SELECT 1 FROM fulfillments f WHERE f.order_id = o.id AND f.status = 'returning') THEN (SELECT min(f.returning_at) FROM fulfillments f WHERE f.order_id = o.id AND f.status = 'returning')
  WHEN ${RETURN_OPEN} THEN (SELECT min(r.created_at) FROM order_returns r WHERE r.order_id = o.id AND r.status = 'requested')
  WHEN EXISTS (SELECT 1 FROM fulfillments f WHERE f.order_id = o.id AND f.status = 'packed') THEN (SELECT min(COALESCE(f.booked_at, f.packed_at)) FROM fulfillments f WHERE f.order_id = o.id AND f.status = 'packed')
  WHEN EXISTS (SELECT 1 FROM fulfillments f WHERE f.order_id = o.id AND f.status = 'shipped') THEN (SELECT min(f.shipped_at) FROM fulfillments f WHERE f.order_id = o.id AND f.status = 'shipped')
  WHEN o.status = 'confirmed' THEN o.confirmed_at
  ELSE COALESCE(o.completed_at, o.cancelled_at, o.updated_at) END`;
