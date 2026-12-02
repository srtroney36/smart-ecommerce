// Pure rules: the order state machine, FIFO costing, the AI's guards, delivery pricing, phones.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canonicalDistrict, deliveryFee, zoneFor, type Zone } from '../src/modules/commerce/pricing.ts';
import { replayFifo } from '../src/modules/inventory/fifo.ts';
import { checkMoney, cleanMessages, guardReply, isMoneyClaim, moneyAmounts } from '../src/modules/ai/guards.ts';
import { chatFromRows } from '../src/modules/ai/agent.ts';
import { shapeReply, CAPABILITIES, windowOpen } from '../src/modules/inbox/channels.ts';
import { derive, guard, parcelGuard, type OrderState } from '../src/modules/orders/state.ts';
import { normalizePhone } from '../src/lib/phone.ts';
import { allows } from '../src/auth/permissions.ts';
import type { AgentOutput } from '../src/modules/ai/contract.ts';

const order = (o: Partial<OrderState> = {}): OrderState => ({
  status: 'confirmed', order_type: 'ready_stock', production_status: null, payment_method: 'cod', on_hold: false, total: 1100,
  items: [{ id: 'i1', quantity: 1, unit_price: 1000, returned_quantity: 0, variant_id: 'v1' }], parcels: [], txns: [], ...o,
});

describe('order state', () => {
  it('derives COD awaiting, then completes when delivered and paid', () => {
    assert.equal(derive(order({ status: 'pending' })).payment_status, 'awaiting');
    const shipped = order({ parcels: [{ id: 'p', status: 'shipped', items: [{ order_item_id: 'i1', quantity: 1 }] }] });
    assert.equal(derive(shipped).fulfillment_status, 'shipped');
    const done = derive({ ...shipped, parcels: [{ ...shipped.parcels[0], status: 'delivered' }], txns: [{ kind: 'payment', amount: 1100 }] });
    assert.equal(done.status, 'completed');
    assert.equal(done.payment_status, 'paid');
  });
  it('a refused parcel frees its units to be sent again and reads as returned', () => {
    const o = order({ parcels: [{ id: 'p', status: 'returned', items: [{ order_item_id: 'i1', quantity: 1 }] }] });
    assert.equal(derive(o).fulfillment_status, 'returned');
    assert.equal(guard(o, 'create_parcel'), null);
  });
  it('guards: no packing before confirmation, production first for pre-orders, no cancel with a parcel on the road', () => {
    assert.equal(guard(order({ status: 'pending' }), 'create_parcel')?.code, 'not_confirmed');
    assert.equal(guard(order({ order_type: 'pre_order' }), 'create_parcel')?.code, 'not_produced');
    assert.equal(guard(order({ order_type: 'pre_order', production_status: 'ready' }), 'create_parcel'), null);
    assert.equal(guard(order({ parcels: [{ id: 'p', status: 'shipped', items: [] }] }), 'cancel')?.code, 'parcel_on_road');
    assert.equal(parcelGuard(order(), { id: 'p', status: 'delivered', items: [] }, 'ship')?.code, 'invalid_parcel_transition');
    // Delivered goods aren't cancelled: they're taken back.
    assert.equal(guard(order({ parcels: [{ id: 'p', status: 'delivered', items: [] }] }), 'cancel')?.code, 'delivered');
  });
  it('on hold: staff can\'t send it out, but what the courier reports still applies', () => {
    const packed = { id: 'p', status: 'packed' as const, items: [] };
    assert.equal(parcelGuard(order({ on_hold: true }), packed, 'ship')?.code, 'on_hold');
    assert.equal(parcelGuard(order({ on_hold: true }), packed, 'deliver')?.code, 'on_hold');
    assert.equal(parcelGuard(order({ on_hold: true }), packed, 'ship', true), null);
    assert.equal(parcelGuard(order({ on_hold: true }), { ...packed, status: 'shipped' }, 'deliver'), null);
  });
  it('a cancelled order holding money is refund_due', () => {
    assert.equal(derive(order({ status: 'cancelled', txns: [{ kind: 'payment', amount: 200 }] })).payment_status, 'refund_due');
  });
});

describe('fifo', () => {
  const b = (id: string, day: number, qty: number, cost: number) => ({ id, received_at: new Date(2026, 0, day), quantity: qty, landed_unit_cost: cost });
  it('costs the oldest layer first and spills into the next', () => {
    const r = replayFifo([b('a', 1, 2, 100), b('b', 2, 5, 150)], [{ key: 'o1', at: new Date(2026, 0, 3), quantity: 3 }], 90);
    assert.equal(r.outflows.get('o1')!.cost, 2 * 100 + 150);
    assert.equal(r.remaining_units, 4);
    assert.equal(r.remaining_value, 600);
  });
  it('units sold before any layer cost the fallback and are counted', () => {
    const r = replayFifo([], [{ key: 'o1', at: new Date(), quantity: 2 }], 90);
    assert.equal(r.outflows.get('o1')!.cost, 180);
    assert.equal(r.uncosted_units, 2);
  });
  it('a return re-enters at the cost it left at', () => {
    const r = replayFifo([b('a', 1, 1, 100), b('b', 2, 1, 200)], [
      { key: 'o1', at: new Date(2026, 0, 3), quantity: 2 }, { key: 'o1', at: new Date(2026, 0, 4), quantity: -1 },
    ], 0);
    assert.equal(r.outflows.get('o1')!.cost, 100);
    assert.equal(r.remaining_value, 200);
  });
});

describe('ai guards', () => {
  it('reads money written every way', () => {
    assert.deepEqual(moneyAmounts('দাম ২১৫০ টাকা, delivery ৳120 and Tk 1,250'), [2150, 120, 1250]);
  });
  it('flags an amount nobody computed', () => {
    assert.deepEqual(checkMoney(['মোট ২৩০০ টাকা'], new Set([2150, 150])), ['price_unverified:2300']);
    assert.deepEqual(checkMoney(['মোট ২৩০০ টাকা'], new Set([2300])), []);
  });
  it('cleans markdown and links, and merges extra bubbles', () => {
    const r = cleanMessages(['**Hi** see https://x.y/z', '- one', 'two', 'three'], []);
    assert.equal(r.messages[0], 'Hi see');
    assert.equal(r.messages.length, 3);
  });
  it('a customer talking about money they sent always goes to a person', () => {
    assert.ok(isMoneyClaim('ami bkash e taka pathaisi'));
    assert.ok(isMoneyClaim('বিকাশে টাকা পাঠিয়েছি'));
    assert.ok(!isMoneyClaim('dam koto?'));
    const out: AgentOutput = { messages: ['জি'], show_products: [], send_image: '', quick_replies: ['ok'], product_handle: '', intent: 'payment', sentiment: 'neutral',
      stage: 'support', substage: '', interest_score: 0, customer_name: '', preferences: '', objections: '', summary: '',
      order: { name: '', phone: '', address: '', area: '', district: '', items: [], payment_method: 'unknown', confirmed: false },
      needs_human: false, handoff: false, handoff_reason: '', owner_note: '' };
    const g = guardReply(out, { banned: [], allowedAmounts: new Set(), catalog: { handles: new Set(), variants: new Map() }, customerText: 'bkash e taka pathiyechi', sentCards: new Set() });
    assert.equal(g.handoff, true);
    assert.deepEqual(g.quick_replies, []);
  });
  it('an order is confirmed only with every detail and real variants', () => {
    const catalog = { handles: new Set(['vase']), variants: new Map([['var_1', { handle: 'vase', price: 100, available: true }]]) };
    const base: AgentOutput['order'] = { name: 'Rahim', phone: '01711-111111', address: 'House 1, Road 2', area: 'Mirpur', district: 'dhaka', items: [{ variant_id: 'var_1', quantity: 2 }], payment_method: 'cod', confirmed: true };
    const out: Omit<AgentOutput, 'order'> = { messages: ['ok'], show_products: [], send_image: '', quick_replies: [], product_handle: '', intent: 'order', sentiment: 'positive', stage: 'ready_to_order', substage: '',
      interest_score: 90, customer_name: '', preferences: '', objections: '', summary: '', needs_human: true, handoff: false, handoff_reason: '', owner_note: '' };
    const ok = guardReply({ ...out, order: base }, { banned: [], allowedAmounts: new Set(), catalog, customerText: '', sentCards: new Set() });
    assert.equal(ok.order.confirmed, true);
    assert.equal(ok.order.phone, '01711111111');
    assert.equal(ok.order.district, 'Dhaka');
    const bad = guardReply({ ...out, order: { ...base, items: [{ variant_id: 'invented', quantity: 1 }] } }, { banned: [], allowedAmounts: new Set(), catalog, customerText: '', sentCards: new Set() });
    assert.equal(bad.order.confirmed, false);
    assert.ok(bad.flags.includes('order_incomplete'));
  });
  it('the model sees the chat with what was shown', () => {
    const r = chatFromRows([
      { id: 1, direction: 'out', author: 'system', text: 'hi', attachments: [], payload: null },
      { id: 2, direction: 'in', author: 'customer', text: 'ki ki ache', attachments: [], payload: null },
      { id: 3, direction: 'out', author: 'ai', text: 'dekhun', attachments: [], payload: { cards: [{ handle: 'vase' }] } },
      { id: 4, direction: 'in', author: 'customer', text: 'eta', attachments: [{ type: 'image', url: 'https://cdn/x.jpg' }], payload: null },
    ]);
    assert.equal(r.messages[0].role, 'user');
    assert.match(r.messages[1].content, /\[sent cards: vase\]/);
    assert.deepEqual(r.messages[2].images, ['https://cdn/x.jpg']);
    assert.ok(r.sentCards.has('vase'));
    assert.equal(r.customerBurst, 'eta');
  });
});

describe('channels', () => {
  it('cards become text where a channel has none; chips are cut to the channel', () => {
    const r = shapeReply({ messages: ['a'], images: [], cards: [{ handle: 'h', title: 'Vase', price: 850, image_url: null, url: 'http://s/p/h' }], chips: ['one', 'two', 'three', 'four'] }, CAPABILITIES.whatsapp);
    assert.equal(r.cards.length, 0);
    assert.match(r.messages[1], /Vase\n৳850/);
    assert.equal(r.chips.length, 3);
  });
  it('the 24-hour window', () => {
    assert.ok(windowOpen('messenger', new Date(Date.now() - 3600_000)));
    assert.ok(!windowOpen('messenger', new Date(Date.now() - 25 * 3600_000)));
    assert.ok(windowOpen('web', null));
  });
});

describe('pricing, phones, permissions', () => {
  const zones: Zone[] = [
    { id: 'a', name: 'Inside Dhaka', districts: ['Dhaka'], base_fee: 100, per_extra_item_fee: 50, free_over: null, eta: null },
    { id: 'b', name: 'Outside', districts: [], base_fee: 150, per_extra_item_fee: 50, free_over: 5000, eta: null },
  ];
  it('delivery: base plus each extra unit, free over a threshold', () => {
    assert.equal(deliveryFee(zoneFor(zones, 'Dhaka'), 3, 0), 200);
    assert.equal(deliveryFee(zoneFor(zones, 'Sylhet'), 1, 0), 150);
    assert.equal(deliveryFee(zoneFor(zones, 'Sylhet'), 1, 6000), 0);
    assert.equal(canonicalDistrict('chittagong'), 'Chattogram');
  });
  it('phones normalise to 01XXXXXXXXX', () => {
    assert.equal(normalizePhone('+880 1711-223344'), '01711223344');
    assert.equal(normalizePhone('০১৭১১২২৩৩৪৪'), '01711223344');
    assert.equal(normalizePhone('12345'), null);
  });
  it('manage never grants high-risk actions', () => {
    assert.ok(allows(['orders:manage'], 'orders:write'));
    assert.ok(!allows(['orders:manage'], 'orders:refund'));
    assert.ok(allows(['orders:write'], 'orders:read'));
    assert.ok(allows(['*'], 'settings:reset'));
  });
});
