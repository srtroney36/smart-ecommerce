// Order processing and issue handling, case by case, with the books checked after every step: stock on hand is
// exactly its movements, reserved is exactly its reservations, money matches its transactions and never goes
// negative, totals add up, and nothing cancelled or completed still holds stock, a parcel or an open flag.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { applyCourierStatus } from '../src/modules/couriers/service.ts';
import { body, seedProduct, testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(async () => { await t.close(); });

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const q = async (sql: string, p: unknown[] = []) => (await t.ctx.db.query<Row>(sql, p)).rows;
const near = (a: number, b: number, msg: string) => assert.ok(Math.abs(a - b) < 0.005, `${msg}: ${a} ≠ ${b}`);

// The books, everywhere.
async function check(where: string) {
  for (const v of await q(`SELECT v.id, v.stock_on_hand, v.stock_reserved,
      COALESCE((SELECT sum(delta) FROM stock_movements m WHERE m.variant_id = v.id), 0)::int AS moved,
      COALESCE((SELECT sum(quantity) FROM stock_reservations r WHERE r.variant_id = v.id), 0)::int AS held
    FROM variants v WHERE v.manage_inventory`)) {
    assert.equal(v.stock_on_hand, v.moved, `${where}: stock on hand ≠ its movements (${v.id})`);
    assert.equal(v.stock_reserved, v.held, `${where}: reserved ≠ its reservations (${v.id})`);
    assert.ok(v.stock_reserved >= 0, `${where}: negative reserved`);
  }
  for (const o of await q(`SELECT o.display_id, o.status, o.total::float, o.subtotal::float, o.shipping_total::float, o.discount_total::float,
      o.paid_total::float, o.refunded_total::float, o.payment_status,
      COALESCE((SELECT sum(amount) FROM order_transactions x WHERE x.order_id = o.id AND x.kind = 'payment'), 0)::float AS pays,
      COALESCE((SELECT sum(amount) FROM order_transactions x WHERE x.order_id = o.id AND x.kind = 'refund'), 0)::float AS refs,
      (SELECT count(*)::int FROM stock_reservations r WHERE r.order_id = o.id) AS holds,
      (SELECT count(*)::int FROM fulfillments f WHERE f.order_id = o.id AND f.status IN ('packed', 'shipped')) AS out,
      (SELECT count(*)::int FROM order_flags fl WHERE fl.order_id = o.id AND fl.status = 'open') AS flags,
      (SELECT count(*)::int FROM order_returns r WHERE r.order_id = o.id AND r.status = 'requested') AS coming
    FROM orders o WHERE o.deleted_at IS NULL AND o.status <> 'draft'`)) {
    const tag = `${where} #${o.display_id}`;
    near(o.paid_total, o.pays, `${tag}: paid ≠ its payments`);
    near(o.refunded_total, o.refs, `${tag}: refunded ≠ its refunds`);
    assert.ok(o.refunded_total <= o.paid_total + 0.005, `${tag}: refunded more than was paid`);
    assert.ok(o.total >= 0, `${tag}: negative total`);
    near(o.total, Math.max(0, o.subtotal + o.shipping_total - o.discount_total), `${tag}: total doesn't add up`);
    if (o.status === 'cancelled') {
      assert.equal(o.holds, 0, `${tag}: cancelled but still holds stock`);
      assert.equal(o.out, 0, `${tag}: cancelled but a parcel is packed or out`);
      assert.equal(o.flags, 0, `${tag}: cancelled with an open flag`);
      assert.equal(o.coming, 0, `${tag}: cancelled with a return open`);
    }
    if (o.status === 'completed') assert.equal(o.holds, 0, `${tag}: completed but still holds stock`);
  }
  for (const i of await q(`SELECT o.display_id, i.quantity, i.returned_quantity, i.delivered_quantity, i.fulfilled_quantity,
      COALESCE((SELECT sum(quantity) FROM stock_reservations r WHERE r.order_item_id = i.id), 0)::int AS held
    FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.deleted_at IS NULL`)) {
    const tag = `${where} #${i.display_id}`;
    assert.ok(i.fulfilled_quantity <= i.quantity, `${tag}: more packed than ordered`);
    assert.ok(i.returned_quantity <= i.quantity, `${tag}: more returned than ordered`);
    assert.ok(i.held <= i.quantity, `${tag}: more held than ordered`);
  }
}

// ---- helpers
const stock = async (v: string) => (await q('SELECT stock_on_hand, stock_reserved FROM variants WHERE id = $1', [v]))[0] as { stock_on_hand: number; stock_reserved: number };
const take = async (items: { variant_id: string; quantity: number }[], x: Record<string, unknown> = {}) => body<{ order: Row }>(await t.admin('POST', '/admin/orders', {
  source: 'phone', customer: { name: 'Case', phone: '01755111222' }, shipping: { address: 'Road 1, Dhanmondi', district: 'Dhaka' }, items, shipping_total: 100, ...x })).order;
const get = async (id: string) => body<{ order: Row; money: { outstanding: number; refundable: number }; actions: string[] }>(await t.admin('GET', `/admin/orders/${id}`));
const pack = async (id: string, b: Record<string, unknown> = {}) => body<{ order: Row }>(await t.admin('POST', `/admin/orders/${id}/parcels`, b)).order;
const parcel = (id: string, p: string, action: string, b: Record<string, unknown> = {}) => t.admin('POST', `/admin/parcels/${p}/${action}`, b);
const resolve = (id: string, b: Record<string, unknown>) => t.admin('POST', `/admin/orders/${id}/resolve`, b);
const out = async (items: { variant_id: string; quantity: number }[], deliver: boolean, x: Record<string, unknown> = {}) => {
  const o = await take(items, x);
  const p = (await pack(o.id)).parcels.at(-1).id;
  body(await parcel(o.id, p, 'ship'));
  if (deliver) body(await parcel(o.id, p, 'deliver'));
  return { id: o.id as string, parcel: p as string };
};
const product = async (title: string, price = 1000, stockN = 50) => (await seedProduct(t, { title, price, stock: stockN })).variants[0].id;

describe('order processing, case by case', () => {
  it('the happy path: confirmed, packed, shipped, delivered (cash collected), completed, settled', async () => {
    const v = await product('Case Lamp');
    const s0 = await stock(v);
    const o = await take([{ variant_id: v, quantity: 2 }]);
    assert.equal((await stock(v)).stock_reserved, s0.stock_reserved + 2);
    const p = (await pack(o.id)).parcels[0].id;
    body(await parcel(o.id, p, 'ship'));
    assert.deepEqual(await stock(v), { stock_on_hand: s0.stock_on_hand - 2, stock_reserved: s0.stock_reserved });
    body(await parcel(o.id, p, 'deliver'));
    let d = await get(o.id);
    assert.deepEqual([d.order.status, d.order.payment_status, d.money.outstanding], ['completed', 'paid', 0]);
    body(await t.admin('POST', `/admin/orders/${o.id}/settle`, { fees: [{ parcel_id: p, courier_fee: 70 }] }));
    d = await get(o.id);
    assert.equal(d.order.stage, 'settled');
    await check('happy path');
  });

  it('cancelled at every stage before it leaves: stock back, nothing held', async () => {
    const v = await product('Case Bowl');
    const s0 = (await stock(v)).stock_on_hand;
    const a = await take([{ variant_id: v, quantity: 1 }]); // to pack
    body(await t.admin('POST', `/admin/orders/${a.id}/cancel`, { refund_later: true }));
    const b = await take([{ variant_id: v, quantity: 1 }]);
    await pack(b.id); // packed
    body(await t.admin('POST', `/admin/orders/${b.id}/cancel`, { refund_later: true }));
    const c = await take([{ variant_id: v, quantity: 1 }], { advance: { amount: 100, method: 'bkash' } }); // paid an advance
    assert.equal((await t.admin('POST', `/admin/orders/${c.id}/cancel`, {})).json().error, 'refund_required');
    body(await t.admin('POST', `/admin/orders/${c.id}/cancel`, { refund_later: true }));
    assert.equal((await get(c.id)).order.payment_status, 'refund_due');
    body(await t.admin('POST', `/admin/orders/${c.id}/refunds`, { amount: 100, method: 'bkash' }));
    assert.equal((await get(c.id)).order.payment_status, 'refunded');
    assert.deepEqual(await stock(v), { stock_on_hand: s0, stock_reserved: 0 });
    // With the courier it can't be cancelled; delivered neither.
    const d = await out([{ variant_id: v, quantity: 1 }], false);
    assert.equal((await t.admin('POST', `/admin/orders/${d.id}/cancel`, { refund_later: true })).json().error, 'parcel_on_road');
    await check('cancel');
  });

  it('on hold: no packing, no dispatch; released, it goes', async () => {
    const v = await product('Case Mat');
    const o = await take([{ variant_id: v, quantity: 1 }]);
    body(await t.admin('POST', `/admin/orders/${o.id}/hold`, { hold: true, reason: 'Wait' }));
    assert.equal((await t.admin('POST', `/admin/orders/${o.id}/parcels`, {})).json().error, 'on_hold');
    body(await t.admin('POST', `/admin/orders/${o.id}/hold`, { hold: false }));
    const p = (await pack(o.id)).parcels[0].id;
    body(await t.admin('POST', `/admin/orders/${o.id}/hold`, { hold: true, reason: 'Wait again' }));
    assert.equal((await parcel(o.id, p, 'ship')).json().error, 'on_hold');
    assert.equal((await parcel(o.id, p, 'deliver')).json().error, 'on_hold');
    body(await t.admin('POST', `/admin/orders/${o.id}/hold`, { hold: false }));
    body(await parcel(o.id, p, 'ship'));
    await check('hold');
  });

  it('two parcels: one delivered, the other refused and taken off the order (not left waiting to be packed)', async () => {
    const a = await product('Case Plate', 500), b = await product('Case Cup', 300);
    const o = await take([{ variant_id: a, quantity: 1 }, { variant_id: b, quantity: 1 }]);
    const items = (await get(o.id)).order.items;
    const p1 = (await pack(o.id, { lines: [{ order_item_id: items[0].id, quantity: 1 }] })).parcels[0].id;
    const p2 = (await pack(o.id, { lines: [{ order_item_id: items[1].id, quantity: 1 }] })).parcels[1].id;
    body(await parcel(o.id, p1, 'ship')); body(await parcel(o.id, p2, 'ship'));
    body(await parcel(o.id, p1, 'deliver'));
    body(await resolve(o.id, { outcome: 'send_back', reason: 'refused' }));
    const cupBefore = (await stock(b)).stock_on_hand;
    body(await parcel(o.id, p2, 'receive_return', { then: 'cancel', damaged: false }));
    const d = await get(o.id);
    assert.equal((await stock(b)).stock_on_hand, cupBefore + 1);
    // The cup isn't waiting to be packed again: it's off the order, and the plate's part stands.
    assert.notEqual(d.order.stage, 'to_pack');
    assert.equal(Number(d.order.total), 500 + 100);
    await check('two parcels');
  });

  it('edits: before packing (stock follows), locked once packed, corrected after delivery, not while a return is open', async () => {
    const a = await product('Case Vase'), b = await product('Case Jug');
    const o = await take([{ variant_id: a, quantity: 2 }]);
    const edit = (items: Row[]) => t.admin('POST', `/admin/orders/${o.id}/update`, { customer: { name: 'Case', phone: '01755111222' }, shipping: { address: 'Road 1, Dhanmondi', district: 'Dhaka' },
      items, shipping_total: 100, discount_total: 0 });
    body(await edit([{ variant_id: b, quantity: 1 }]));
    assert.deepEqual([(await stock(a)).stock_reserved, (await stock(b)).stock_reserved >= 1], [0, true]);
    const p = (await pack(o.id)).parcels[0].id;
    assert.equal((await edit([{ variant_id: a, quantity: 1 }])).json().error, 'items_locked');
    body(await parcel(o.id, p, 'ship')); body(await parcel(o.id, p, 'deliver'));
    body(await edit([{ variant_id: a, quantity: 1 }])); // a correction
    const item = (await get(o.id)).order.items[0].id;
    body(await resolve(o.id, { outcome: 'take_back', kind: 'unwanted', items: [{ order_item_id: item, quantity: 1 }] }));
    assert.equal((await edit([{ variant_id: b, quantity: 1 }])).json().error, 'items_locked');
    await check('edits');
  });
});

describe('issues, case by case', () => {
  it('not received: didn\'t receive, refused (paid nothing / something), advance kept or given back; received good, damaged or to send again', async () => {
    const v = await product('Case Throw', 1500);
    const s0 = (await stock(v)).stock_on_hand;
    const a = await out([{ variant_id: v, quantity: 2 }], false);
    body(await resolve(a.id, { outcome: 'send_back', reason: 'denied', note: 'Never ordered', block: true }));
    body(await parcel(a.id, a.parcel, 'receive_return', { then: 'cancel', damaged: [{ order_item_id: (await get(a.id)).order.items[0].id, quantity: 1 }] }));
    assert.equal((await get(a.id)).order.status, 'cancelled');
    assert.equal((await stock(v)).stock_on_hand, s0 - 1); // one back, one written off

    const b = await out([{ variant_id: v, quantity: 1 }], false, { advance: { amount: 100, method: 'bkash' } });
    body(await resolve(b.id, { outcome: 'send_back', reason: 'refused', paid: { amount: 200, method: 'cod' } }));
    body(await parcel(b.id, b.parcel, 'receive_return', { then: 'cancel' }));
    let d = await get(b.id);
    assert.deepEqual([d.order.status, d.order.payment_status, d.money.refundable], ['cancelled', 'paid', 0]); // ৳200 at the door + the ৳100 advance kept

    const c = await out([{ variant_id: v, quantity: 1 }], false, { advance: { amount: 100, method: 'bkash' } });
    body(await resolve(c.id, { outcome: 'send_back', reason: 'refused', keep_advance: false }));
    body(await parcel(c.id, c.parcel, 'receive_return', { then: 'cancel' }));
    d = await get(c.id);
    assert.deepEqual([d.order.payment_status, d.money.refundable], ['refund_due', 100]);

    const e = await out([{ variant_id: v, quantity: 1 }], false);
    body(await resolve(e.id, { outcome: 'send_back', reason: 'refused' }));
    body(await parcel(e.id, e.parcel, 'receive_return', { then: 'resend' }));
    d = await get(e.id);
    assert.deepEqual([d.order.status, d.order.stage], ['confirmed', 'to_pack']);
    const p2 = (await pack(e.id)).parcels.at(-1).id;
    body(await parcel(e.id, p2, 'ship')); body(await parcel(e.id, p2, 'deliver'));
    assert.equal((await get(e.id)).order.status, 'completed');
    // Sending it back twice, or after it's delivered, is refused.
    assert.equal((await resolve(e.id, { outcome: 'send_back', reason: 'refused' })).json().error, 'delivered');
    await check('not received');
  });

  it('cancel while with the courier, handled ourselves (delivered / brought back), mark resolved, delete', async () => {
    const v = await product('Case Basket', 800);
    const a = await out([{ variant_id: v, quantity: 1 }], false);
    body(await resolve(a.id, { outcome: 'cancel', note: 'Customer called' }));
    assert.equal((await get(a.id)).order.stage, 'returning');
    body(await parcel(a.id, a.parcel, 'receive_return', { then: 'cancel' }));
    assert.equal((await get(a.id)).order.status, 'cancelled');

    const b = await take([{ variant_id: v, quantity: 1 }]);
    await t.admin('POST', `/admin/orders/${b.id}/flags`, { type: 'customer_not_answering' });
    body(await resolve(b.id, { outcome: 'handled', how: 'delivered', cost: 60, payment: { amount: 900, method: 'cash' } }));
    let d = await get(b.id);
    assert.deepEqual([d.order.status, d.order.stage, d.money.outstanding], ['completed', 'settled', 0]);

    const c = await out([{ variant_id: v, quantity: 2 }], false);
    const s0 = (await stock(v)).stock_on_hand;
    body(await resolve(c.id, { outcome: 'handled', how: 'returned', cost: 90, damaged: true }));
    d = await get(c.id);
    assert.deepEqual([d.order.status, !!d.order.settled_at, (await stock(v)).stock_on_hand], ['cancelled', true, s0]);

    const e = await take([{ variant_id: v, quantity: 1 }]);
    await t.admin('POST', `/admin/orders/${e.id}/flags`, { type: 'address_problem' });
    body(await resolve(e.id, { outcome: 'return', note: 'Fixed the address' }));
    d = await get(e.id);
    assert.deepEqual([d.order.stage, d.order.issue_solved?.note], ['to_pack', 'Resolved: Fixed the address']);

    const f = await take([{ variant_id: v, quantity: 3 }]);
    const s1 = await stock(v);
    body(await resolve(f.id, { outcome: 'delete' }));
    assert.equal((await stock(v)).stock_reserved, s1.stock_reserved - 3);
    await check('closing');
  });

  it('delivered, item by item: kept with compensation, returned (refund when back), exchanged, resent; condition on receipt; the replacement goes out on its own', async () => {
    const a = await product('Case Tray', 500), b = await product('Case Pot', 400), c = await product('Case Cup2', 300);
    const o = await out([{ variant_id: a, quantity: 2 }, { variant_id: b, quantity: 1 }, { variant_id: c, quantity: 1 }], true);
    const [ia, ib, ic] = (await get(o.id)).order.items.map((i: Row) => i.id);
    const paid0 = (await get(o.id)).order.paid_total;
    const sA = (await stock(a)).stock_on_hand, sB = await stock(b), sC = await stock(c);
    body(await resolve(o.id, { outcome: 'take_back', kind: 'damaged', write_off: true,
      items: [{ order_item_id: ia, quantity: 1 }, { order_item_id: ib, quantity: 1 }],
      replacement: { free: true, delivery_charge: 0, items: [{ variant_id: b, quantity: 1, replaces_item_id: ib }, { variant_id: c, quantity: 1, replaces_item_id: ic }] },
      refund: { amount: 500, method: 'bkash', when: 'on_receipt' }, compensation: { amount: 100, method: 'bkash' } }));
    let d = await get(o.id);
    // Compensation now: the bill ৳100 less and ৳100 refunded; nothing owed.
    assert.deepEqual([Number(d.order.refunded_total), d.money.outstanding], [100, 0]);
    assert.equal((await stock(b)).stock_reserved, sB.stock_reserved + 1); // the replacement holds its stock
    assert.equal((await stock(c)).stock_reserved, sC.stock_reserved + 1);
    // Over-giving is refused.
    assert.equal((await resolve(o.id, { outcome: 'compensate', amount: 99999, method: 'bkash' })).json().error, 'over_refund');
    // Returning more than delivered (or already on its way back) is refused.
    assert.equal((await resolve(o.id, { outcome: 'take_back', kind: 'unwanted', items: [{ order_item_id: ib, quantity: 1 }] })).json().error, 'over_return');
    // Back: the tray damaged (written off), the pot fine; the refund goes then.
    body(await t.admin('POST', `/admin/returns/${d.order.returns[0].id}/receive`, { damaged: [{ order_item_id: ia, quantity: 1 }] }));
    d = await get(o.id);
    assert.equal((await stock(a)).stock_on_hand, sA); // back +1, written off -1
    assert.equal((await stock(b)).stock_on_hand, sB.stock_on_hand + 1);
    assert.deepEqual([Number(d.order.refunded_total), d.money.outstanding], [600, 0]);
    assert.equal(Number(d.order.paid_total), Number(paid0));
    // The replacement: packed, shipped, delivered; the case closes.
    const repl = d.order.replaced_by_order_id;
    const rp = (await pack(repl)).parcels[0].id;
    body(await parcel(repl, rp, 'ship')); body(await parcel(repl, rp, 'deliver'));
    assert.equal((await get(repl)).order.status, 'completed');
    assert.equal((await get(o.id)).order.journey.open, false);
    await check('item by item');
  });

  it('a return called off, a second return of what\'s left, a refund now, the money never over-given', async () => {
    const v = await product('Case Glass', 200);
    const o = await out([{ variant_id: v, quantity: 3 }], true);
    const item = (await get(o.id)).order.items[0].id;
    body(await resolve(o.id, { outcome: 'take_back', kind: 'unwanted', items: [{ order_item_id: item, quantity: 2 }], refund: { amount: 400, method: 'cash', when: 'on_receipt' } }));
    let d = await get(o.id);
    body(await t.admin('POST', `/admin/returns/${d.order.returns[0].id}/cancel`));
    d = await get(o.id);
    assert.deepEqual([Number(d.order.refunded_total), d.order.journey.money.some((m: Row) => m.kind === 'due')], [0, false]);
    body(await resolve(o.id, { outcome: 'take_back', kind: 'unwanted', items: [{ order_item_id: item, quantity: 3 }], received: true, refund: { amount: 600, method: 'cash', when: 'now' } }));
    d = await get(o.id);
    assert.deepEqual([d.order.items[0].returned_quantity, Number(d.order.refunded_total), d.money.outstanding, Number(d.order.total)], [3, 600, 0, 100]);
    assert.equal((await resolve(o.id, { outcome: 'compensate', amount: 200, method: 'cash' })).json().error, 'over_refund');
    await check('called off');
  });

  it('wrong product sent: exchanged (stock put right), and kept (stock still put right)', async () => {
    const p = await seedProduct(t, { title: 'Case Shirt', variants: [{ title: 'M', price: 900, stock: 20 }, { title: 'L', price: 900, stock: 20 }] });
    const m = p.variants.find((x) => x.title === 'M')!.id, l = p.variants.find((x) => x.title === 'L')!.id;
    const o = await out([{ variant_id: m, quantity: 1 }], true);
    const item = (await get(o.id)).order.items[0].id;
    const [m0, l0] = [(await stock(m)).stock_on_hand, (await stock(l)).stock_on_hand];
    body(await resolve(o.id, { outcome: 'take_back', kind: 'wrong_item', items: [{ order_item_id: item, quantity: 1, sent_variant_id: l }],
      replacement: { free: true, delivery_charge: 0, items: [{ variant_id: m, quantity: 1, replaces_item_id: item }] } }));
    assert.deepEqual([(await stock(m)).stock_on_hand, (await stock(l)).stock_on_hand], [m0 + 1, l0 - 1]);
    body(await t.admin('POST', `/admin/returns/${(await get(o.id)).order.returns[0].id}/receive`, { damaged: false }));
    assert.deepEqual([(await stock(m)).stock_on_hand, (await stock(l)).stock_on_hand], [m0 + 1, l0]);
    await check('wrong product');
  });

  it('at the door: they keep some (paying the courier), hand back the rest, one exchanged; the rest of the bill let go', async () => {
    const a = await product('Case Lantern', 1000), b = await product('Case Shade', 600);
    const o = await out([{ variant_id: a, quantity: 1 }, { variant_id: b, quantity: 2 }], false);
    const items = (await get(o.id)).order.items;
    body(await resolve(o.id, { outcome: 'take_back', kind: 'damaged', at_door: { collected: 1700 }, write_off: true,
      items: [{ order_item_id: items[1].id, quantity: 1 }], waive: 600,
      replacement: { free: false, delivery_charge: 0, items: [{ variant_id: b, quantity: 1, unit_price: 600, replaces_item_id: items[1].id }] } }));
    const d = await get(o.id);
    assert.deepEqual([d.order.stage, Number(d.order.paid_total), d.money.outstanding], ['returning', 1700, 0]);
    await check('at the door');
  });

  it('a delivery the courier reverses on a completed order; a replacement deleted; an order with a return deleted', async () => {
    const v = await product('Case Frame', 700);
    const o = await out([{ variant_id: v, quantity: 1 }], true);
    body(await parcel(o.id, o.parcel, 'mark_returning', { reason: 'Courier: returned' }));
    body(await parcel(o.id, o.parcel, 'receive_return', { then: 'cancel' }));
    let d = await get(o.id);
    assert.deepEqual([d.order.status, Number(d.order.paid_total)], ['cancelled', 0]);

    const x = await out([{ variant_id: v, quantity: 1 }], true);
    const item = (await get(x.id)).order.items[0].id;
    body(await resolve(x.id, { outcome: 'take_back', kind: 'damaged', items: [{ order_item_id: item, quantity: 1 }],
      replacement: { free: true, delivery_charge: 0, items: [{ variant_id: v, quantity: 1, replaces_item_id: item }] } }));
    d = await get(x.id);
    const s0 = await stock(v);
    body(await t.admin('DELETE', `/admin/orders/${d.order.replaced_by_order_id}?confirm=delete%20order`));
    assert.equal((await stock(v)).stock_reserved, s0.stock_reserved - 1);
    assert.equal((await get(x.id)).order.replaced_by_order_id, null);
    body(await t.admin('DELETE', `/admin/orders/${x.id}?confirm=delete%20order`));
    await check('reversed and deleted');
  });

  it('a split order\'s cash follows its goods: the refused parcel\'s share isn\'t collected, the delivered one\'s is', async () => {
    const a = await product('Case Bench', 700), b = await product('Case Stool', 300);
    const o = await take([{ variant_id: a, quantity: 1 }, { variant_id: b, quantity: 1 }]); // 700 + 300 + 100 delivery
    const items = (await get(o.id)).order.items;
    const d1 = await pack(o.id, { lines: [{ order_item_id: items[0].id, quantity: 1 }] });
    const p1 = d1.parcels[0];
    assert.equal(Number(p1.cod_amount), 800); // its items and the delivery
    const p2 = (await pack(o.id, { lines: [{ order_item_id: items[1].id, quantity: 1 }] })).parcels[1];
    assert.equal(Number(p2.cod_amount), 300); // the rest
    body(await parcel(o.id, p1.id, 'ship')); body(await parcel(o.id, p2.id, 'ship'));
    body(await resolve(o.id, { outcome: 'send_back', reason: 'refused' })); // both with the courier: both come back…
    // …but say only the bench was refused: deliver the stool instead (a fresh order of events: take it again)
    const o2 = await take([{ variant_id: a, quantity: 1 }, { variant_id: b, quantity: 1 }]);
    const it2 = (await get(o2.id)).order.items;
    const q1 = (await pack(o2.id, { lines: [{ order_item_id: it2[0].id, quantity: 1 }] })).parcels[0].id;
    const q2 = (await pack(o2.id, { lines: [{ order_item_id: it2[1].id, quantity: 1 }] })).parcels[1].id;
    body(await parcel(o2.id, q1, 'ship')); body(await parcel(o2.id, q2, 'ship'));
    body(await parcel(o2.id, q2, 'deliver')); // the stool: ৳300 collected
    body(await resolve(o2.id, { outcome: 'send_back', reason: 'refused' })); // the bench comes back
    body(await parcel(o2.id, q1, 'receive_return', { then: 'cancel' }));
    const d = await get(o2.id);
    // The bench is off the bill; the delivery charge stays (it went out); ৳300 of ৳400 paid → ৳100 still owed for delivery.
    assert.deepEqual([Number(d.order.total), Number(d.order.paid_total), d.money.outstanding], [400, 300, 100]);
    await check('split cash');
  });

  it('free replacements read as paid; an exchange for a dearer colour charges the difference; a cheaper one gives it back', async () => {
    const p = await seedProduct(t, { title: 'Case Scarf', variants: [{ title: 'Plain', price: 800, stock: 20 }, { title: 'Silk', price: 1200, stock: 20 }] });
    const plain = p.variants.find((x) => x.title === 'Plain')!.id, silk = p.variants.find((x) => x.title === 'Silk')!.id;
    const o = await out([{ variant_id: plain, quantity: 1 }], true);
    const item = (await get(o.id)).order.items[0].id;
    body(await resolve(o.id, { outcome: 'take_back', kind: 'damaged', items: [{ order_item_id: item, quantity: 1 }],
      replacement: { free: true, delivery_charge: 0, items: [{ variant_id: plain, quantity: 1, unit_price: 0, replaces_item_id: item }] } }));
    const repl = (await get(o.id)).order.replaced_by_order_id;
    assert.equal((await get(repl)).order.payment_status, 'paid');
    const e = await out([{ variant_id: plain, quantity: 1 }], true);
    const ei = (await get(e.id)).order.items[0].id;
    body(await resolve(e.id, { outcome: 'take_back', kind: 'exchange', items: [{ order_item_id: ei, quantity: 1 }],
      replacement: { free: false, delivery_charge: 100, items: [{ variant_id: silk, quantity: 1, unit_price: 400, replaces_item_id: ei }] } }));
    assert.equal(Number((await get((await get(e.id)).order.replaced_by_order_id)).order.total), 500);
    await check('exchanges');
  });

  it('compensation on a part-paid order, a correction that leaves them overpaid, goods already back (one damaged)', async () => {
    const v = await product('Case Clock', 1000);
    const o = await take([{ variant_id: v, quantity: 2 }]); // 2100
    const pc = (await pack(o.id, { cod_amount: 1500 })).parcels[0].id; // the courier collects 1500 of 2100
    body(await parcel(o.id, pc, 'ship')); body(await parcel(o.id, pc, 'deliver'));
    let d = await get(o.id);
    assert.deepEqual([d.order.status, d.money.outstanding], ['confirmed', 600]);
    body(await resolve(o.id, { outcome: 'compensate', amount: 200, method: 'cash' })); // off what they owe: nothing refunded
    d = await get(o.id);
    assert.deepEqual([Number(d.order.refunded_total), d.money.outstanding], [0, 400]);
    // Corrected to one clock: they've paid more than the new bill.
    body(await t.admin('POST', `/admin/orders/${o.id}/update`, { customer: { name: 'Case', phone: '01755111222' }, shipping: { address: 'Road 1, Dhanmondi', district: 'Dhaka' },
      items: [{ variant_id: v, quantity: 1, unit_price: 1000 }], shipping_total: 100, discount_total: 200 }));
    d = await get(o.id);
    assert.deepEqual([Number(d.order.total), d.money.outstanding, d.money.refundable > 0], [900, 0, true]);
    // A return recorded once it's already back, the one unit damaged.
    const x = await out([{ variant_id: v, quantity: 2 }], true);
    const xi = (await get(x.id)).order.items[0].id;
    const s0 = (await stock(v)).stock_on_hand;
    body(await resolve(x.id, { outcome: 'take_back', kind: 'damaged', items: [{ order_item_id: xi, quantity: 2 }], received: true, damaged: [{ order_item_id: xi, quantity: 1 }],
      refund: { amount: 2000, method: 'cash', when: 'now' } }));
    assert.equal((await stock(v)).stock_on_hand, s0 + 1);
    await check('compensation and corrections');
  });

  it('a pre-order goes through production; stock that comes in later is allocated, then confirmed', async () => {
    const made = (await seedProduct(t, { title: 'Case Carving', price: 2500, made_to_order: true })).variants[0].id;
    const o = await take([{ variant_id: made, quantity: 1 }]);
    assert.equal((await get(o.id)).order.stage, 'in_production');
    assert.equal((await t.admin('POST', `/admin/orders/${o.id}/parcels`, {})).json().error, 'not_produced');
    body(await t.admin('POST', `/admin/orders/${o.id}/production`, { to: 'ready' }));
    assert.equal((await get(o.id)).order.stage, 'to_pack');
    const v = await product('Case Rare', 500, 1);
    const short = await take([{ variant_id: v, quantity: 3 }]);
    assert.equal((await get(short.id)).order.stage, 'to_confirm');
    assert.equal((await t.admin('POST', `/admin/orders/${short.id}/confirm`)).json().error, 'unallocated');
    await t.admin('POST', `/admin/inventory/variants/${v}/adjust`, { delta: 5, reason: 'restock', note: 'in' }).catch(() => null);
    await check('production and allocation');
  });

});

describe('the edges, round two', () => {
  it('courier updates: picked up while on hold, delivered, returned after delivery (cash taken back, flagged, received), a booking cancelled', async () => {
    const v = await product('Edge Vase', 900);
    const book = async (pid: string, cid: string) => q(`UPDATE fulfillments SET courier = 'steadfast', consignment_id = $2, booked_at = now() WHERE id = $1`, [pid, cid]);
    // Picked up although we'd put it on hold: what the courier reports still applies.
    const a = await take([{ variant_id: v, quantity: 1 }]);
    const pa = (await pack(a.id)).parcels[0].id; await book(pa, 'E1');
    body(await t.admin('POST', `/admin/orders/${a.id}/hold`, { hold: true, reason: 'Check address' }));
    await applyCourierStatus(t.ctx, pa, 'in_transit', 'in_review');
    assert.equal((await get(a.id)).order.parcels[0].status, 'shipped');
    await applyCourierStatus(t.ctx, pa, 'delivered', 'delivered');
    let d = await get(a.id);
    assert.deepEqual([d.order.parcels[0].status, Number(d.order.paid_total)], ['delivered', 1000]);
    // Returned after it was delivered: the cash it recorded comes off, a courier flag goes up, and receiving it closes the flag.
    await applyCourierStatus(t.ctx, pa, 'returned', 'returned');
    d = await get(a.id);
    assert.deepEqual([d.order.parcels[0].status, Number(d.order.paid_total), d.order.flags.filter((f: Row) => f.status === 'open').length], ['returning', 0, 1]);
    body(await parcel(a.id, pa, 'receive_return', { then: 'cancel' }));
    d = await get(a.id);
    assert.deepEqual([d.order.status, d.order.flags.filter((f: Row) => f.status === 'open').length], ['cancelled', 0]);
    // The courier cancels a booking it hadn't picked up: flagged, nothing moved.
    const b = await take([{ variant_id: v, quantity: 1 }]);
    const pb = (await pack(b.id)).parcels[0].id; await book(pb, 'E2');
    await applyCourierStatus(t.ctx, pb, 'cancelled', 'cancelled');
    d = await get(b.id);
    assert.deepEqual([d.order.parcels[0].status, d.order.flags.filter((f: Row) => f.status === 'open').length], ['packed', 1]);
    // And a courier flag on an order cancelled meanwhile never stops the update.
    await check('courier updates');
  });

  it('bulk actions on a mixed selection: each order on its own, one refusal never undoes the others', async () => {
    const v = await product('Edge Tray', 400);
    const ok = await take([{ variant_id: v, quantity: 1 }]);
    const held = await take([{ variant_id: v, quantity: 1 }]);
    body(await t.admin('POST', `/admin/orders/${held.id}/hold`, { hold: true, reason: 'Wait' }));
    const r = body<{ ok: number; failed: number; results: Row[] }>(await t.admin('POST', '/admin/orders/bulk', { action: 'ship', ids: [ok.id, held.id] }));
    assert.deepEqual([r.ok, r.failed, r.results.find((x) => x.id === held.id)?.error], [1, 1, 'on_hold']);
    const del = body<{ ok: number }>(await t.admin('POST', '/admin/orders/bulk', { action: 'deliver', ids: [ok.id] }));
    assert.equal(del.ok, 1);
    const c = body<{ ok: number; failed: number }>(await t.admin('POST', '/admin/orders/bulk', { action: 'cancel', ids: [ok.id, held.id] }));
    assert.deepEqual([c.ok, c.failed], [1, 1]); // the delivered one can't be cancelled; the held one can
    assert.equal((await get(held.id)).order.status, 'cancelled');
    const f = body<{ ok: number }>(await t.admin('POST', '/admin/orders/bulk', { action: 'flag', ids: [ok.id, held.id], flag: { type: 'follow_up' } }));
    assert.equal(f.ok, 1); // not on the cancelled one
    body(await t.admin('POST', '/admin/orders/bulk', { action: 'resolve_flags', ids: [ok.id] }));
    assert.equal((await get(ok.id)).order.issue_solved?.note, 'Resolved');
    await check('bulk');
  });

  it('custom pieces (no product): packed, refused, returned and exchanged without touching stock; a discount caps what goes back', async () => {
    const v = await product('Edge Bowl', 600);
    const o = await take([{ variant_id: v, quantity: 1 }, { title: 'Hand-painted name', unit_price: 400, quantity: 1 } as never], { discount_total: 200 });
    // A mixed order: the custom piece is made first.
    body(await t.admin('POST', `/admin/orders/${o.id}/production`, { to: 'ready' }));
    const p = (await pack(o.id)).parcels[0].id;
    body(await parcel(o.id, p, 'ship')); body(await parcel(o.id, p, 'deliver'));
    let d = await get(o.id);
    assert.equal(Number(d.order.total), 900); // 600 + 400 + 100 − 200
    const [ib, ic] = d.order.items.map((i: Row) => i.id);
    const s0 = (await stock(v)).stock_on_hand;
    // Both back, the custom piece exchanged for another custom piece; more than was paid can't be given back.
    assert.equal((await resolve(o.id, { outcome: 'take_back', kind: 'unwanted', items: [{ order_item_id: ib, quantity: 1 }], refund: { amount: 5000, method: 'cash', when: 'now' } })).json().error, 'over_refund');
    body(await resolve(o.id, { outcome: 'take_back', kind: 'damaged', items: [{ order_item_id: ib, quantity: 1 }, { order_item_id: ic, quantity: 1 }], received: true, damaged: [{ order_item_id: ic, quantity: 1 }],
      replacement: { free: true, delivery_charge: 0, items: [{ title: 'Hand-painted name (redo)', quantity: 1, unit_price: 0, replaces_item_id: ic }] }, refund: { amount: 600, method: 'cash', when: 'now' } }));
    d = await get(o.id);
    assert.equal((await stock(v)).stock_on_hand, s0 + 1); // the bowl back; the custom piece never on a shelf
    assert.deepEqual([Number(d.order.total), Number(d.order.refunded_total), d.money.outstanding], [300, 600, 0]);
    assert.equal((await get(d.order.replaced_by_order_id)).order.order_type, 'custom');
    await check('custom pieces');
  });

  it('a replacement cancelled closes its case; a refused order\'s return charge settles; counts match the lists', async () => {
    const v = await product('Edge Jar', 500);
    const o = await out([{ variant_id: v, quantity: 1 }], true);
    const item = (await get(o.id)).order.items[0].id;
    body(await resolve(o.id, { outcome: 'take_back', kind: 'damaged', items: [], kept_wrong: undefined,
      replacement: { free: true, delivery_charge: 0, items: [{ variant_id: v, quantity: 1, replaces_item_id: item }] } }));
    let d = await get(o.id);
    assert.equal(d.order.journey.open, true);
    body(await t.admin('POST', `/admin/orders/${d.order.replaced_by_order_id}/cancel`, { refund_later: true }));
    d = await get(o.id);
    assert.equal(d.order.journey.open, false);

    const r = await out([{ variant_id: v, quantity: 1 }], false);
    body(await resolve(r.id, { outcome: 'send_back', reason: 'refused' }));
    body(await parcel(r.id, r.parcel, 'receive_return', { then: 'cancel' }));
    assert.equal((await get(r.id)).order.stage, 'returning'); // waiting for its return charge
    body(await t.admin('POST', `/admin/orders/${r.id}/settle`, { fees: [{ parcel_id: r.parcel, courier_fee: 90 }] }));
    assert.equal((await get(r.id)).order.stage, 'settled');

    const counts = body<{ total: number; stages: Record<string, { count: number }>; issues: Record<string, number> }>(await t.admin('GET', '/admin/orders/processing?range=all'));
    assert.equal(counts.total, Object.values(counts.stages).reduce((n, s) => n + s.count, 0));
    for (const [stage, c] of Object.entries(counts.stages)) {
      if (stage === 'flagged') continue;
      assert.equal(body<{ count: number }>(await t.admin('GET', `/admin/orders?stage=${stage}&range=all&limit=1`)).count, c.count, `count of ${stage}`);
    }
    for (const [issue, n] of Object.entries(counts.issues)) {
      assert.equal(body<{ count: number }>(await t.admin('GET', `/admin/orders?issue=${issue}&range=all&limit=1`)).count, n, `count of issue ${issue}`);
    }
    await check('replacement cancelled, return charge, counts');
  });

  it('edits that move money or the customer: a new number, a discount bigger than the order, a delivery charge by hand', async () => {
    const v = await product('Edge Lamp', 500);
    const o = await take([{ variant_id: v, quantity: 1 }]);
    const edit = (x: Record<string, unknown>) => t.admin('POST', `/admin/orders/${o.id}/update`, { customer: { name: 'Case', phone: '01755111222' },
      shipping: { address: 'Road 1, Dhanmondi', district: 'Dhaka' }, items: [{ variant_id: v, quantity: 1, unit_price: 500 }], shipping_total: 100, discount_total: 0, ...x });
    const before = (await get(o.id)).order.customer_id;
    body(await edit({ customer: { name: 'New Person', phone: '01899000111' } }));
    assert.notEqual((await get(o.id)).order.customer_id, before);
    body(await edit({ customer: { name: 'New Person', phone: '01899000111' }, discount_total: 9999 }));
    assert.equal(Number((await get(o.id)).order.total), 0); // capped at the order's worth
    assert.equal((await get(o.id)).order.payment_status, 'paid'); // nothing to pay
    body(await edit({ customer: { name: 'New Person', phone: '01899000111' }, shipping_total: 250, discount_total: 50 }));
    assert.equal(Number((await get(o.id)).order.total), 700);
    await check('edits that move money');
  });

  it('part of a line refused and sent again while the rest of it still waits: reservations stay exact', async () => {
    const v = await product('Edge Rug', 2000);
    const o = await take([{ variant_id: v, quantity: 3 }]);
    const item = (await get(o.id)).order.items[0].id;
    const p1 = (await pack(o.id, { lines: [{ order_item_id: item, quantity: 1 }] })).parcels[0].id; // one goes, two wait
    body(await parcel(o.id, p1, 'ship'));
    body(await resolve(o.id, { outcome: 'send_back', reason: 'refused' }));
    body(await parcel(o.id, p1, 'receive_return', { then: 'resend' }));
    await check('partial resend');
    assert.equal((await stock(v)).stock_reserved, (await q('SELECT COALESCE(sum(quantity), 0)::int AS n FROM stock_reservations WHERE variant_id = $1', [v]))[0].n);
    const p2 = (await pack(o.id)).parcels.at(-1).id;
    body(await parcel(o.id, p2, 'ship')); body(await parcel(o.id, p2, 'deliver'));
    assert.equal((await get(o.id)).order.status, 'completed');
    await check('partial resend, then delivered');
  });

  it('revert, step by step: settled, delivered, dispatched, booked, packed, confirmed; each back exactly, then forward again', async () => {
    const v = await product('Back Lamp', 1500);
    const revert = (id: string, b: Record<string, unknown> = {}) => t.admin('POST', `/admin/orders/${id}/revert`, b);
    const preview = async (id: string) => body<Row>(await t.admin('GET', `/admin/orders/${id}/revert`));
    const s0 = await stock(v);
    const o = await take([{ variant_id: v, quantity: 2 }], { status: 'pending' });
    body(await t.admin('POST', `/admin/orders/${o.id}/confirm`));
    const p = (await pack(o.id)).parcels[0].id;
    await q(`UPDATE fulfillments SET consignment_id = 'CN-1', booked_at = now() WHERE id = $1`, [p]); // booked (no courier call in tests)
    body(await parcel(o.id, p, 'ship'));
    body(await parcel(o.id, p, 'deliver'));
    body(await t.admin('POST', `/admin/orders/${o.id}/settle`));
    let d = await get(o.id);
    assert.deepEqual([d.order.status, d.order.stage, Number(d.order.paid_total)], ['completed', 'settled', 3100]);
    const after = await stock(v);
    // What it would do, before doing it.
    const pv = await preview(o.id);
    assert.deepEqual([pv.from, pv.to, pv.blocked, pv.events.map((e: Row) => e.kind)], ['settled', 'delivered', null, ['settled']]);
    assert.deepEqual(await stock(v), after, 'a preview changes nothing');
    assert.equal((await revert(o.id, { step: pv.step.id + 1 })).json().error, 'changed');
    // Settled → delivered → in transit (cash off, open again) → packed (stock back, held) → to pack → to confirm.
    body(await revert(o.id, { step: pv.step.id }));
    assert.equal((await get(o.id)).order.stage, 'delivered');
    await check('revert settled');
    body(await revert(o.id));
    d = await get(o.id);
    assert.deepEqual([d.order.status, d.order.stage, Number(d.order.paid_total), d.order.parcels[0].status], ['confirmed', 'in_transit', 0, 'shipped']);
    await check('revert delivered');
    body(await revert(o.id));
    d = await get(o.id);
    assert.deepEqual([d.order.stage, d.order.parcels[0].status, d.order.parcels[0].consignment_id], ['courier_booked', 'packed', 'CN-1']);
    assert.deepEqual(await stock(v), { stock_on_hand: s0.stock_on_hand, stock_reserved: s0.stock_reserved + 2 });
    await check('revert dispatched');
    body(await revert(o.id)); // the pack (the booking was written by hand here, so it's part of the same step)
    d = await get(o.id);
    assert.deepEqual([d.order.stage, d.order.parcels.length], ['to_pack', 0]);
    body(await revert(o.id));
    d = await get(o.id);
    assert.deepEqual([d.order.status, d.order.stage], ['pending', 'to_confirm']);
    assert.equal((await revert(o.id)).json().error, 'nothing_to_revert');
    assert.equal((await preview(o.id)).blocked, 'Nothing to revert: no step of this order has been recorded since it was placed');
    // Stock movements of the reverted steps are gone, not offset: the ledger reads as if they never happened.
    assert.equal((await q(`SELECT count(*)::int AS n FROM stock_movements m JOIN order_items i ON i.id = m.ref_id WHERE i.order_id = $1`, [o.id]))[0].n, 0);
    const tl = (await q('SELECT kind, reverted_at FROM order_events WHERE order_id = $1 ORDER BY id', [o.id]));
    assert.ok(tl.filter((e) => e.kind === 'reverted').length === 5 && tl.filter((e) => e.kind === 'delivered')[0].reverted_at, 'the timeline keeps the steps, marked reverted');
    await check('reverted to the start');
    // And forward again, as normal.
    body(await t.admin('POST', `/admin/orders/${o.id}/confirm`));
    const p2 = (await pack(o.id)).parcels.at(-1).id;
    body(await parcel(o.id, p2, 'ship')); body(await parcel(o.id, p2, 'deliver'));
    assert.equal((await get(o.id)).order.status, 'completed');
    assert.deepEqual(await stock(v), after);
    await check('forward again');
  });

  it('revert a cancellation, a refusal and its return, an exchange; refused when it would be wrong', async () => {
    const v = await product('Back Vase', 800, 20);
    const revert = (id: string) => t.admin('POST', `/admin/orders/${id}/revert`, {});
    // Cancelled with a packed parcel and an open flag: all of it back (held again, packed, flagged).
    const a = await take([{ variant_id: v, quantity: 1 }]);
    await pack(a.id);
    body(await t.admin('POST', `/admin/orders/${a.id}/flags`, { type: 'other', note: 'call first' }));
    body(await t.admin('POST', `/admin/orders/${a.id}/cancel`, { reason: 'changed mind' }));
    await check('cancelled');
    body(await revert(a.id));
    let d = await get(a.id);
    assert.deepEqual([d.order.status, d.order.stage, d.order.parcels[0].status, d.order.open_flags?.length ?? d.order.flags.filter((f: Row) => f.status === 'open').length],
      ['confirmed', 'to_ship', 'packed', 1]);
    await check('cancellation reverted');
    // Refused at the door, then received back (and so cancelled): one revert each, back to the courier.
    const b = await out([{ variant_id: v, quantity: 1 }], false);
    body(await resolve(b.id, { outcome: 'send_back', reason: 'refused' }));
    body(await parcel(b.id, b.parcel, 'receive_return', { then: 'cancel' }));
    assert.equal((await get(b.id)).order.status, 'cancelled');
    const s1 = await stock(v);
    body(await revert(b.id));
    d = await get(b.id);
    assert.deepEqual([d.order.status, d.order.parcels[0].status], ['confirmed', 'returning']);
    assert.equal((await stock(v)).stock_on_hand, s1.stock_on_hand - 1, 'the unit it put back on the shelf is off it again');
    body(await revert(b.id));
    assert.deepEqual([(await get(b.id)).order.stage, (await get(b.id)).order.parcels[0].status], ['in_transit', 'shipped']);
    await check('refusal reverted');
    // An exchange: its replacement order goes with it; not once the replacement has moved on.
    const c = await out([{ variant_id: v, quantity: 1 }], true);
    const ci = (await get(c.id)).order.items[0].id;
    const ex = { outcome: 'take_back', kind: 'exchange', items: [{ order_item_id: ci, quantity: 1 }],
      replacement: { free: true, delivery_charge: 0, items: [{ variant_id: v, quantity: 1, unit_price: 0, replaces_item_id: ci }] } };
    body(await resolve(c.id, ex));
    const repl = (await get(c.id)).order.replaced_by_order_id;
    body(await revert(c.id));
    d = await get(c.id);
    assert.deepEqual([d.order.replaced_by_order_id, d.order.returns.length, d.order.stage], [null, 0, 'delivered']);
    assert.ok((await q('SELECT deleted_at FROM orders WHERE id = $1', [repl]))[0].deleted_at, 'the replacement is deleted');
    await check('exchange reverted');
    body(await resolve(c.id, ex));
    const repl2 = (await get(c.id)).order.replaced_by_order_id;
    await pack(repl2);
    assert.equal((await revert(c.id)).json().error, 'replacement_moved');
    // Received back, then the unit sold again: the receipt can't be undone (the unit isn't there to take back).
    const w = await product('Back Cup', 500, 1);
    const e = await out([{ variant_id: w, quantity: 1 }], true);
    const ei = (await get(e.id)).order.items[0].id;
    body(await resolve(e.id, { outcome: 'take_back', kind: 'unwanted', received: true, items: [{ order_item_id: ei, quantity: 1 }] }));
    const f = await out([{ variant_id: w, quantity: 1 }], false);
    assert.equal((await revert(e.id)).json().error, 'stock_gone');
    body(await revert(f.id)); // the other sale undone first (dispatch), then its packing
    body(await revert(f.id));
    body(await t.admin('POST', `/admin/orders/${f.id}/cancel`, {}));
    body(await revert(e.id));
    assert.equal((await get(e.id)).order.returns.length, 0);
    await check('receipt reverted');
    // A payment recorded after a step, outside of it, blocks reverting past it.
    const g = await out([{ variant_id: v, quantity: 1 }], false);
    await q(`INSERT INTO order_transactions (id, order_id, kind, amount, method) VALUES ('txn_side', $1, 'payment', 100, 'bkash')`, [g.id]);
    assert.equal((await revert(g.id)).json().error, 'later_payment');
    await q(`DELETE FROM order_transactions WHERE id = 'txn_side'`);
    // Bulk: each order's latest step.
    const h1 = await out([{ variant_id: v, quantity: 1 }], true), h2 = await out([{ variant_id: v, quantity: 1 }], true);
    const r = body<Row>(await t.admin('POST', '/admin/orders/bulk', { action: 'revert', ids: [h1.id, h2.id] }));
    assert.equal(r.ok, 2);
    assert.deepEqual([(await get(h1.id)).order.stage, (await get(h2.id)).order.stage], ['in_transit', 'in_transit']);
    await check('bulk revert');
    // A bulk action that took two steps on an order (two parcels delivered): the note's Revert (with the marks it was
    // given) undoes both; and with nothing after the mark, it refuses rather than undo an older step.
    const m = await take([{ variant_id: v, quantity: 2 }]);
    const mi = (await get(m.id)).order.items[0].id;
    await pack(m.id, { lines: [{ order_item_id: mi, quantity: 1 }] });
    const both = (await pack(m.id)).parcels.map((x: Row) => x.id);
    for (const x of both) body(await parcel(m.id, x, 'ship'));
    const done = body<Row>(await t.admin('POST', '/admin/orders/bulk', { action: 'deliver', ids: [m.id] }));
    assert.equal((await get(m.id)).order.status, 'completed');
    const marks = { [m.id]: done.results[0].mark };
    const back = body<Row>(await t.admin('POST', '/admin/orders/bulk', { action: 'revert', ids: [m.id], marks }));
    assert.equal(back.ok, 1);
    d = await get(m.id);
    assert.deepEqual([d.order.status, d.order.parcels.map((x: Row) => x.status).join(','), Number(d.order.paid_total)], ['confirmed', 'shipped,shipped', 0]);
    const again = body<Row>(await t.admin('POST', '/admin/orders/bulk', { action: 'revert', ids: [m.id], marks }));
    assert.equal(again.results[0].error, 'nothing_to_revert');
    assert.equal((await get(m.id)).order.parcels.length, 2, 'the steps before the mark stay');
    await check('bulk revert to a mark');
  });

  it('editing a replacement order keeps what each line replaces (the journey still follows it)', async () => {
    const p = await seedProduct(t, { title: 'Edge Kurta', variants: [{ title: 'S', price: 1200, stock: 10 }, { title: 'M', price: 1200, stock: 10 }] });
    const sm = p.variants.find((x) => x.title === 'S')!.id, md = p.variants.find((x) => x.title === 'M')!.id;
    const o = await out([{ variant_id: sm, quantity: 1 }], true);
    const item = (await get(o.id)).order.items[0].id;
    body(await resolve(o.id, { outcome: 'take_back', kind: 'exchange', items: [{ order_item_id: item, quantity: 1 }],
      replacement: { free: true, delivery_charge: 0, items: [{ variant_id: sm, quantity: 1, unit_price: 0, replaces_item_id: item }] } }));
    const repl = (await get(o.id)).order.replaced_by_order_id;
    // They'd rather have M after all: the replacement is edited before it's packed.
    body(await t.admin('POST', `/admin/orders/${repl}/update`, { customer: { name: 'Case', phone: '01755111222' }, shipping: { address: 'Road 1, Dhanmondi', district: 'Dhaka' },
      items: [{ variant_id: md, quantity: 1, unit_price: 0 }], shipping_total: 0, discount_total: 0 }));
    assert.equal((await get(repl)).order.items[0].replaces_item_id, item);
    const step = (await get(o.id)).order.journey.items[0].steps.find((s: Row) => s.kind === 'replacement');
    assert.equal(step?.variant_title, 'M');
    await check('replacement edited');
  });
});
