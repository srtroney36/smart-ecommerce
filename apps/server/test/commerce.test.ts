// End to end through the HTTP API: website checkout, the processing queue, couriers, money, stock and profit.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { body, json, seedProduct, testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => {
  t = await testApp({ STEADFAST_API_KEY: 'k', STEADFAST_SECRET_KEY: 's' });
});
after(() => t.close());

const variantStock = async (id: string) => body<{ variant: { stock_on_hand: number; stock_reserved: number } }>(await t.admin('GET', `/admin/inventory/variants/${id}`)).variant;
const checkout = (variantId: string, quantity = 1, extra: Record<string, unknown> = {}) => t.store('POST', '/store/checkout', {
  name: 'Rahim Uddin', phone: '01711223344', address: 'House 5, Road 3, Mirpur', district: 'Dhaka', payment_method: 'cod',
  items: [{ variant_id: variantId, quantity }], ...extra,
});

describe('website order to delivered', () => {
  it('reserves stock at checkout, confirms, packs, books, ships, delivers, collects COD and completes', async () => {
    const p = await seedProduct(t, { price: 1000, cost: 400, stock: 5 });
    const v = p.variants[0].id;

    // Cart with a delivery quote and a promo
    await t.admin('POST', '/admin/promotions', { code: 'SAVE100', kind: 'fixed', value: 100 });
    const cart = body<{ cart: { id: string } }>(await t.store('POST', '/store/carts')).cart;
    await t.store('POST', `/store/carts/${cart.id}/items`, { variant_id: v, quantity: 2 });
    const priced = body<{ cart: { subtotal: number; shipping_total: number; discount_total: number; total: number } }>(
      await t.store('POST', `/store/carts/${cart.id}`, { district: 'Dhaka', promo_code: 'save100' })).cart;
    assert.deepEqual([priced.subtotal, priced.shipping_total, priced.discount_total, priced.total], [2000, 150, 100, 2050]);

    const placed = body<{ order: { id: string; total: number } }>(await t.store('POST', `/store/carts/${cart.id}/complete`, {
      name: 'Rahim Uddin', phone: '+8801711223344', address: 'House 5, Road 3, Mirpur', payment_method: 'cod' }));
    assert.equal(placed.order.total, 2050);
    assert.deepEqual(await variantStock(v), { ...(await variantStock(v)), stock_on_hand: 5, stock_reserved: 2 });

    // The queue shows it waiting for confirmation, with the customer's delivery record
    const q1 = body<{ stages: Record<string, { count: number }> }>(await t.admin('GET', '/admin/orders/processing'));
    assert.equal(q1.stages.to_confirm.count, 1);
    const id = placed.order.id;
    let d = body<{ order: { status: string; payment_status: string; stage: string }; actions: string[] }>(await t.admin('POST', `/admin/orders/${id}/confirm`));
    assert.equal(d.order.status, 'confirmed');
    assert.equal(d.order.payment_status, 'awaiting');
    assert.ok(d.actions.includes('create_parcel'));

    // Pack and book with Steadfast (faked)
    await t.admin('POST', '/admin/settings/couriers', { enabled: { steadfast: true }, rates: { steadfast: { inside_dhaka: 70, outside_dhaka: 130 } } });
    t.routes.push((url) => url.includes('packzy.com/api/v1/create_order') ? json(200, { status: 200, consignment: { consignment_id: 'C123', tracking_code: 'TRK9' } }) : null);
    const packed = body<{ order: { parcels: { id: string; status: string; cod_amount: number; courier_fee: number; consignment_id: string }[]; stage: string } }>(
      await t.admin('POST', `/admin/orders/${id}/parcels`, { courier: 'steadfast', book: true }));
    const parcel = packed.order.parcels[0];
    assert.equal(parcel.cod_amount, 2050);
    assert.equal(parcel.consignment_id, 'C123');
    assert.equal(parcel.courier_fee, 70);
    assert.equal(packed.order.stage, 'courier_booked');

    // The courier's status sync performs the real actions: in transit ships (stock leaves), delivered collects COD.
    t.routes.unshift((url) => url.includes('status_by_cid/C123') ? json(200, { delivery_status: 'pending' }) : null);
    body(await t.admin('POST', '/admin/couriers/sync'));
    assert.deepEqual([(await variantStock(v)).stock_on_hand, (await variantStock(v)).stock_reserved], [3, 0]);
    t.routes.unshift((url) => url.includes('status_by_cid/C123') ? json(200, { delivery_status: 'delivered' }) : null);
    body(await t.admin('POST', '/admin/couriers/sync'));
    d = body(await t.admin('GET', `/admin/orders/${id}`));
    assert.equal(d.order.status, 'completed');
    assert.equal(d.order.payment_status, 'paid');
    assert.equal(d.order.stage, 'delivered');
    assert.equal(body<{ stages: Record<string, { count: number }> }>(await t.admin('GET', '/admin/orders/processing')).stages.delivered.count, 1);

    // Profit: 2050 collected − FIFO cost 2×400 − courier 70
    const econ = body<{ economics: { revenue: number; cost_of_goods: number; courier_cost: number; profit: number } }>(await t.admin('GET', `/admin/orders/${id}`)).economics;
    assert.deepEqual([econ.revenue, econ.cost_of_goods, econ.courier_cost, econ.profit], [2050, 800, 70, 1180]);

    // Settle with what Steadfast actually charged (the booking didn't state it): the order moves to Settled and
    // the real charge feeds its profit and the Settled tab's totals.
    const settled = body<{ order: { stage: string }; economics: { courier_cost: number; profit: number } }>(
      await t.admin('POST', `/admin/orders/${id}/settle`, { fees: [{ parcel_id: parcel.id, courier_fee: 85 }] }));
    assert.equal(settled.order.stage, 'settled');
    assert.deepEqual([settled.economics.courier_cost, settled.economics.profit], [85, 1165]);
    const counts = body<{ stages: Record<string, { count: number }>; settled: { orders: number; revenue: number; courier_charges: number } }>(await t.admin('GET', '/admin/orders/processing'));
    assert.deepEqual([counts.stages.delivered.count, counts.stages.settled.count], [0, 1]);
    assert.deepEqual(counts.settled, { orders: 1, revenue: 2050, courier_charges: 85 });

    // Tracking for the customer
    const tracked = body<{ order: { status: string } }>(await t.store('GET', `/store/track?order=${body<{ order: { display_id: number } }>(await t.admin('GET', `/admin/orders/${id}`)).order.display_id}&phone=01711223344`));
    assert.equal(tracked.order.status, 'completed');
  });

  it('refuses more than is in stock, and stock health stays clean', async () => {
    const p = await seedProduct(t, { title: 'Rare Pot', stock: 1 });
    const r = await checkout(p.variants[0].id, 2);
    assert.equal(r.statusCode, 409);
    assert.equal(r.json().error, 'out_of_stock');
    const health = body<{ ok: boolean }>(await t.admin('GET', '/admin/inventory/health'));
    assert.equal(health.ok, true);
  });

  it('a refused parcel comes back: stock returns, the order cancels, the courier fee stays a loss', async () => {
    const p = await seedProduct(t, { title: 'Lamp', price: 2000, cost: 900, stock: 3 });
    const v = p.variants[0].id;
    const id = body<{ order: { id: string } }>(await checkout(v)).order.id;
    await t.admin('POST', `/admin/orders/${id}/confirm`);
    const parcel = body<{ order: { parcels: { id: string }[] } }>(await t.admin('POST', `/admin/orders/${id}/parcels`, { courier_fee: 60 })).order.parcels[0].id;
    await t.admin('POST', `/admin/parcels/${parcel}/ship`, {});
    assert.equal((await variantStock(v)).stock_on_hand, 2);
    await t.admin('POST', `/admin/parcels/${parcel}/mark_returning`, { reason: 'Customer refused' });
    const back = body<{ order: { status: string; fulfillment_status: string }; economics: { profit: number } }>(await t.admin('POST', `/admin/parcels/${parcel}/receive_return`, { then: 'cancel' }));
    assert.equal(back.order.status, 'cancelled');
    assert.equal(back.order.fulfillment_status, 'cancelled');
    assert.equal((await variantStock(v)).stock_on_hand, 3);
    assert.equal(back.economics.profit, -60);
  });

  it('cancelling releases the reservation; cancelling with money held needs the refund', async () => {
    const p = await seedProduct(t, { title: 'Cushion', price: 500, stock: 4 });
    const v = p.variants[0].id;
    // A phone order with a bKash advance
    const o = body<{ order: { id: string; payment_status: string } }>(await t.admin('POST', '/admin/orders', {
      source: 'phone', customer: { name: 'Karim', phone: '01811000000' }, shipping: { address: 'Agrabad', district: 'Chattogram' },
      items: [{ variant_id: v, quantity: 1 }], advance: { amount: 150, method: 'bkash', reference: 'TRX1' },
    }));
    assert.equal(o.order.payment_status, 'partially_paid');
    assert.equal((await variantStock(v)).stock_reserved, 1);
    const refused = await t.admin('POST', `/admin/orders/${o.order.id}/cancel`, { reason: 'changed mind' });
    assert.equal(refused.json().error, 'refund_required');
    const c = body<{ order: { status: string; payment_status: string } }>(await t.admin('POST', `/admin/orders/${o.order.id}/cancel`, { reason: 'changed mind', refund_amount: 150, refund_method: 'bkash' }));
    assert.deepEqual([c.order.status, c.order.payment_status], ['cancelled', 'refunded']);
    assert.equal((await variantStock(v)).stock_reserved, 0);
  });

  it('pre-orders skip stock and pass through production', async () => {
    const p = await seedProduct(t, { title: 'Name Plate', price: 1800, made_to_order: true });
    const id = body<{ order: { id: string } }>(await checkout(p.variants[0].id)).order.id;
    const d = body<{ order: { order_type: string } }>(await t.admin('POST', `/admin/orders/${id}/confirm`));
    assert.equal(d.order.order_type, 'pre_order');
    assert.equal((await t.admin('POST', `/admin/orders/${id}/parcels`, {})).json().error, 'not_produced');
    const r = body<{ order: { stage: string } }>(await t.admin('POST', `/admin/orders/${id}/production`, { to: 'ready', production_cost: 700 }));
    assert.equal(r.order.stage, 'to_pack');
  });

  it('orders taken without stock wait unallocated in to confirm until the stock is allocated', async () => {
    const p = await seedProduct(t, { title: 'Last Vase', price: 900, stock: 1 });
    const v = p.variants[0].id;
    type Card = { id: string; status: string; stage: string; unallocated: number; stock_in: boolean; items: { allocated: boolean }[] };
    const phoneOrder = async () => body<{ order: { id: string } }>(await t.admin('POST', '/admin/orders', {
      source: 'phone', customer: { name: 'Nila', phone: '01911000000' }, shipping: { address: 'Banani', district: 'Dhaka' },
      items: [{ variant_id: v, quantity: 1 }],
    })).order.id;
    const card = async (id: string) => body<{ orders: Card[] }>(await t.admin('GET', '/admin/orders?stage=to_confirm&limit=200')).orders.find((o) => o.id === id);
    const stage = async (id: string) => body<{ order: { stage: string; status: string } }>(await t.admin('GET', `/admin/orders/${id}`)).order;

    // Staff take two orders for the one vase on the shelf: the first takes it, the second waits unallocated.
    const first = await phoneOrder();
    const second = await phoneOrder();
    assert.deepEqual(await stage(first), { ...(await stage(first)), status: 'confirmed', stage: 'to_pack' });
    const c = await card(second);
    assert.deepEqual([c?.status, c?.unallocated, c?.stock_in, c?.items[0].allocated], ['pending', 1, false, false]);
    assert.equal((await variantStock(v)).stock_reserved, 1); // nothing reserved past the shelf: stock health stays clean
    assert.equal(body<{ ok: boolean }>(await t.admin('GET', '/admin/inventory/health')).ok, true);
    assert.equal(body<{ unallocated: number; unallocated_stock_in: number }>(await t.admin('GET', '/admin/orders/processing')).unallocated, 1);

    // It can't be confirmed, or allocated, while the shelf is empty.
    assert.equal((await t.admin('POST', `/admin/orders/${second}/confirm`)).json().error, 'unallocated');
    assert.equal((await t.admin('POST', `/admin/orders/${second}/allocate`)).json().error, 'still_short');

    // The first order is cancelled, its vase is free: allocate, then confirm, and it goes to be packed.
    await t.admin('POST', `/admin/orders/${first}/cancel`, { reason: 'changed mind' });
    assert.equal((await card(second))?.stock_in, true);
    const bulk = body<{ ok: number }>(await t.admin('POST', '/admin/orders/bulk', { action: 'allocate', ids: [second] }));
    assert.equal(bulk.ok, 1);
    assert.equal((await variantStock(v)).stock_reserved, 1);
    await t.admin('POST', `/admin/orders/${second}/confirm`);
    assert.equal((await stage(second)).stage, 'to_pack');

    // Packed without a courier: Packed. Then booked: Courier booked. Then dispatched: In transit.
    const parcel = body<{ order: { parcels: { id: string }[]; stage: string } }>(await t.admin('POST', `/admin/orders/${second}/parcels`, {})).order;
    assert.equal(parcel.stage, 'to_ship');
    await t.ctx.db.query(`UPDATE fulfillments SET consignment_id = 'C777', booked_at = now() WHERE id = $1`, [parcel.parcels[0].id]);
    assert.equal((await stage(second)).stage, 'courier_booked');
    await t.admin('POST', `/admin/parcels/${parcel.parcels[0].id}/ship`, {});
    assert.equal((await stage(second)).stage, 'in_transit');
  });

  it('the website takes an out-of-stock product only when backorder is on, and leaves it unallocated', async () => {
    const off = await seedProduct(t, { title: 'Sold Out Bowl', stock: 0 });
    assert.equal((await checkout(off.variants[0].id)).json().error, 'out_of_stock');
    const on = await seedProduct(t, { title: 'Backorder Bowl', stock: 0, allow_backorder: true });
    const o = body<{ order: { id: string } }>(await checkout(on.variants[0].id)).order;
    const d = body<{ order: { status: string; stage: string; items: { allocated: boolean }[] } }>(await t.admin('GET', `/admin/orders/${o.id}`)).order;
    assert.deepEqual([d.status, d.stage, d.items[0].allocated], ['pending', 'to_confirm', false]);
    assert.equal((await variantStock(on.variants[0].id)).stock_reserved, 0);
  });

  it('a courier that states its charge when booking settles the order by itself on delivery', async () => {
    const p = await seedProduct(t, { title: 'Jute Mat', price: 800, stock: 3 });
    const id = body<{ order: { id: string } }>(await checkout(p.variants[0].id)).order.id;
    await t.admin('POST', `/admin/orders/${id}/confirm`);
    t.routes.unshift((url) => url.includes('packzy.com/api/v1/create_order') ? json(200, { status: 200, consignment: { consignment_id: 'C900', tracking_code: 'T900', delivery_charge: 60 } }) : null);
    const packed = body<{ order: { stage: string; parcels: { id: string }[] } }>(await t.admin('POST', `/admin/orders/${id}/parcels`, { courier: 'steadfast', book: true })).order;
    assert.equal(packed.stage, 'courier_booked');
    await t.admin('POST', `/admin/parcels/${packed.parcels[0].id}/deliver`, {});
    assert.equal(body<{ order: { stage: string } }>(await t.admin('GET', `/admin/orders/${id}`)).order.stage, 'settled');
  });

  it('a return waits in coming back until it is received and its charge is settled', async () => {
    const p = await seedProduct(t, { title: 'Wall Plate', price: 1200, stock: 2 });
    const id = body<{ order: { id: string } }>(await checkout(p.variants[0].id)).order.id;
    await t.admin('POST', `/admin/orders/${id}/confirm`);
    const parcel = body<{ order: { parcels: { id: string }[] } }>(await t.admin('POST', `/admin/orders/${id}/parcels`, { courier_fee: 60 })).order.parcels[0].id;
    await t.admin('POST', `/admin/parcels/${parcel}/ship`, {});
    await t.admin('POST', `/admin/parcels/${parcel}/mark_returning`, { reason: 'Refused' });
    const stage = async () => body<{ order: { stage: string } }>(await t.admin('GET', `/admin/orders/${id}`)).order.stage;
    // Settled while still on its way back: stays in Coming back until it's received.
    await t.admin('POST', `/admin/orders/${id}/settle`, { fees: [{ parcel_id: parcel, courier_fee: 90 }] });
    assert.equal(await stage(), 'returning');
    await t.admin('POST', `/admin/parcels/${parcel}/receive_return`, { then: 'cancel' });
    assert.equal(await stage(), 'settled');
  });

  it('counts follow the period: orders placed before it only show as still open', async () => {
    const all = body<{ total: number; earlier_open: number }>(await t.admin('GET', '/admin/orders/processing'));
    const future = body<{ total: number; earlier_open: number; stages: Record<string, { count: number }> }>(
      await t.admin('GET', '/admin/orders/processing?from=2099-01-01&to=2099-01-31'));
    assert.equal(future.total, 0);
    assert.ok(future.earlier_open > 0 && future.earlier_open <= all.total);
    const carried = body<{ total: number }>(await t.admin('GET', '/admin/orders/processing?from=2099-01-01&to=2099-01-31&carry=true'));
    assert.equal(carried.total, future.earlier_open);
  });

  it('ready-stock and custom items together make a mixed order: the shelf items hold stock, the custom piece is made', async () => {
    const p = await seedProduct(t, { title: 'Brass Bowl', price: 1500, cost: 600, stock: 4 });
    const v = p.variants[0].id;
    const o = body<{ order: { id: string; order_type: string; stage: string } }>(await t.admin('POST', '/admin/orders', {
      source: 'phone', customer: { name: 'Mitu', phone: '01611000000' }, shipping: { address: 'Uttara', district: 'Dhaka' },
      items: [{ variant_id: v, quantity: 1 }, { title: 'Engraved name plate', unit_price: 900, quantity: 1 }],
    })).order;
    assert.deepEqual([o.order_type, o.stage], ['mixed', 'in_production']);
    assert.equal((await variantStock(v)).stock_reserved, 1);
    assert.equal((await t.admin('POST', `/admin/orders/${o.id}/parcels`, {})).json().error, 'not_produced');
    const ready = body<{ order: { stage: string } }>(await t.admin('POST', `/admin/orders/${o.id}/production`, { to: 'ready', production_cost: 300 })).order;
    assert.equal(ready.stage, 'to_pack');
    const parcel = body<{ order: { parcels: { id: string }[] } }>(await t.admin('POST', `/admin/orders/${o.id}/parcels`, {})).order.parcels[0].id;
    await t.admin('POST', `/admin/parcels/${parcel}/ship`, {});
    assert.deepEqual([(await variantStock(v)).stock_on_hand, (await variantStock(v)).stock_reserved], [3, 0]);
    // Cost: the bowl's FIFO cost plus the plate's production cost.
    const econ = body<{ economics: { cost_of_goods: number } }>(await t.admin('GET', `/admin/orders/${o.id}`)).economics;
    assert.equal(econ.cost_of_goods, 900);
  });

  it('orders keep a billing address, and customers keep delivery and billing defaults', async () => {
    const p = await seedProduct(t, { title: 'Desk Lamp', price: 1400, stock: 10 });
    const v = p.variants[0].id;
    type Addr = { id: string; address: string; district: string; is_default: boolean; is_default_billing: boolean };
    type Detail = { order: { id: string; customer_id: string; billing_same_as_shipping: boolean; billing_name: string | null; billing_address: string | null; billing_district: string | null } };
    const customer = async (id: string) => body<{ customer: { addresses: Addr[] } }>(await t.admin('GET', `/admin/customers/${id}`)).customer.addresses;

    // A staff order billed to the office: the delivery address and the billing address are both remembered.
    const o = body<{ order: { id: string } }>(await t.admin('POST', '/admin/orders', {
      source: 'facebook', customer: { name: 'Rumana Haque', phone: '01799000111' }, shipping: { address: 'House 4, Road 2, Dhanmondi', district: 'Dhaka' },
      billing: { name: 'Haque Traders', address: 'Suite 9, Motijheel C/A', district: 'Dhaka' }, items: [{ variant_id: v, quantity: 1 }],
    })).order;
    const d = body<Detail>(await t.admin('GET', `/admin/orders/${o.id}`)).order;
    assert.deepEqual([d.billing_same_as_shipping, d.billing_name, d.billing_address], [false, 'Haque Traders', 'Suite 9, Motijheel C/A']);
    let book = await customer(d.customer_id);
    assert.equal(book.length, 2);
    assert.deepEqual(book.map((a) => [a.address, a.is_default, a.is_default_billing]),
      [['House 4, Road 2, Dhanmondi', true, false], ['Suite 9, Motijheel C/A', false, true]]);

    // Another order: the address book already has entries, so it is left alone; no billing given bills the delivery address.
    const o2 = body<{ order: { id: string } }>(await t.admin('POST', '/admin/orders', {
      source: 'phone', customer: { name: 'Rumana Haque', phone: '01799000111' }, shipping: { address: 'Gulshan 1, Road 5', district: 'Dhaka' }, items: [{ variant_id: v, quantity: 1 }],
    })).order;
    assert.equal(body<Detail>(await t.admin('GET', `/admin/orders/${o2.id}`)).order.billing_same_as_shipping, true);
    assert.equal((await customer(d.customer_id)).length, 2);

    // Staff add an address as the new billing default (it takes the default off the old one), then make it the delivery default too.
    const added = body<{ id: string }>(await t.admin('POST', `/admin/customers/${d.customer_id}/addresses`, {
      name: 'Rumana Haque', address: 'Banani, Road 11', district: 'Dhaka', is_default_billing: true })).id;
    book = await customer(d.customer_id);
    assert.deepEqual(book.filter((a) => a.is_default_billing).map((a) => a.id), [added]);
    await t.admin('POST', `/admin/customers/${d.customer_id}/addresses/${added}/default`, { for: 'shipping' });
    book = await customer(d.customer_id);
    assert.deepEqual([book.filter((a) => a.is_default).map((a) => a.id), book.filter((a) => a.is_default_billing).map((a) => a.id)], [[added], [added]]);
    assert.equal((await t.admin('POST', `/admin/customers/${d.customer_id}/addresses`, { name: 'X', address: 'Somewhere', district: 'Atlantis' })).json().error, 'invalid_district');

    // The billing address of an order can be changed, or set back to the delivery address.
    await t.admin('POST', `/admin/orders/${o2.id}/edit`, { billing: { name: 'Haque Traders', address: 'Suite 9, Motijheel C/A', district: 'Dhaka' } });
    assert.equal(body<Detail>(await t.admin('GET', `/admin/orders/${o2.id}`)).order.billing_address, 'Suite 9, Motijheel C/A');
    await t.admin('POST', `/admin/orders/${o2.id}/edit`, { billing: null });
    const back = body<Detail>(await t.admin('GET', `/admin/orders/${o2.id}`)).order;
    assert.deepEqual([back.billing_same_as_shipping, back.billing_address], [true, null]);

    // The website checkout takes an optional billing address too; a new customer's book gets the delivery address for both.
    const w = body<{ order: { id: string } }>(await checkout(v, 1, { phone: '01899000222', name: 'Sabbir', billing: { address: 'Agrabad C/A, Level 3', district: 'Chattogram' } })).order;
    const wd = body<Detail>(await t.admin('GET', `/admin/orders/${w.id}`)).order;
    assert.deepEqual([wd.billing_same_as_shipping, wd.billing_district], [false, 'Chattogram']);
    const wbook = await customer(wd.customer_id);
    assert.deepEqual(wbook.map((a) => [a.district, a.is_default, a.is_default_billing]), [['Dhaka', true, false], ['Chattogram', false, true]]);
  });

  it('keeps an alternative number, and sends the tracking link by SMS and into the chat', async () => {
    const p = await seedProduct(t, { title: 'Rope Basket', price: 950, stock: 10 });
    const v = p.variants[0].id;
    const take = (alt: string | null) => t.admin('POST', '/admin/orders', {
      source: 'facebook', customer: { name: 'Mim', phone: '01755000111', alt_phone: alt }, shipping: { address: 'Kalabagan, Road 2', district: 'Dhaka' },
      items: [{ variant_id: v, quantity: 1 }, { title: 'Gift wrap', unit_price: 50, quantity: 1 }],
    });
    type D = { order: { id: string; customer_id: string; customer_alt_phone: string | null; tracking_sent_at: string | null } };

    // The alternative number is kept (and on the customer); the main number again is dropped; a bad one is refused.
    const o = body<D>(await take('+8801855000222')).order;
    const d = body<D>(await t.admin('GET', `/admin/orders/${o.id}`)).order;
    assert.equal(d.customer_alt_phone, '01855000222');
    assert.equal((await t.ctx.db.query<{ alt_phone: string }>('SELECT alt_phone FROM customers WHERE id = $1', [d.customer_id])).rows[0].alt_phone, '01855000222');
    assert.equal(body<D>(await t.admin('GET', `/admin/orders/${body<D>(await take('01755000111')).order.id}`)).order.customer_alt_phone, null);
    assert.equal((await take('12345')).json().error, 'invalid_alt_phone');
    await t.admin('POST', `/admin/orders/${o.id}/edit`, { customer_alt_phone: null });
    assert.equal(body<D>(await t.admin('GET', `/admin/orders/${o.id}`)).order.customer_alt_phone, null);

    // Not before a courier has it.
    assert.equal((await t.admin('POST', `/admin/orders/${o.id}/send-tracking`)).json().error, 'not_booked');

    // Booked, an SMS gateway set up, and the order linked to a website chat: the link goes both ways.
    await t.admin('POST', `/admin/orders/${o.id}/production`, { to: 'ready' });
    const parcel = body<{ order: { parcels: { id: string }[] } }>(await t.admin('POST', `/admin/orders/${o.id}/parcels`, {})).order.parcels[0].id;
    await t.ctx.db.query(`UPDATE fulfillments SET courier = 'steadfast', consignment_id = 'C555', booked_at = now() WHERE id = $1`, [parcel]);
    await t.ctx.db.query(`INSERT INTO conversations (id, channel, external_id, name) VALUES ('conv_track', 'web', 'visitor-1', 'Mim')`);
    await t.ctx.db.query(`UPDATE orders SET conversation_id = 'conv_track' WHERE id = $1`, [o.id]);
    (t.ctx.config.secrets as { smsApiKey?: string }).smsApiKey = 'sms-key';
    await t.admin('POST', '/admin/settings/notifications', { sms: { enabled: true, api_url: 'https://sms.test/send', sender_id: 'SHOP' } });
    const texts: string[] = [];
    t.routes.unshift((url, init) => { if (!url.startsWith('https://sms.test')) return null; texts.push(String(init?.body ?? '')); return json(200, { ok: true }); });
    const r = body<{ tracking: { sms: string; inbox: string; sent: boolean; link: string } }>(await t.admin('POST', `/admin/orders/${o.id}/send-tracking`)).tracking;
    assert.deepEqual([r.sms, r.inbox, r.sent], ['sent', 'sent', true]);
    assert.equal(r.link, `http://shop.test/order-tracking?order=${body<{ order: { display_id: number } }>(await t.admin('GET', `/admin/orders/${o.id}`)).order.display_id}&phone=01755000111`);
    assert.ok(decodeURIComponent(texts[0].replace(/\+/g, ' ')).includes('C555'));
    const msg = (await t.ctx.db.query<{ text: string; delivery: string }>(`SELECT text, delivery FROM messages WHERE conversation_id = 'conv_track' ORDER BY id DESC LIMIT 1`)).rows[0];
    assert.ok(msg.text.includes(r.link) && msg.delivery === 'sent');
    assert.ok(body<D>(await t.admin('GET', `/admin/orders/${o.id}`)).order.tracking_sent_at);

    // No SMS gateway and no chat: in bulk it says why it wasn't sent.
    (t.ctx.config.secrets as { smsApiKey?: string }).smsApiKey = undefined;
    await t.ctx.db.query(`UPDATE orders SET conversation_id = NULL WHERE id = $1`, [o.id]);
    const bulk = body<{ ok: number; results: { ok: boolean; message?: string }[] }>(await t.admin('POST', '/admin/orders/bulk', { action: 'send_tracking', ids: [o.id] }));
    assert.equal(bulk.ok, 0);
    assert.match(bulk.results[0].message ?? '', /SMS not set up/);
  });

  it('flagged orders wait in their own stage until resolved: back to work, cancelled, deleted, or delivered directly', async () => {
    const p = await seedProduct(t, { title: 'Clay Lantern', price: 1200, cost: 500, stock: 10 });
    const v = p.variants[0].id;
    const take = async () => body<{ order: { id: string } }>(await t.admin('POST', '/admin/orders', {
      source: 'phone', customer: { name: 'Rimi', phone: '01755000333' }, shipping: { address: 'Mirpur 2', district: 'Dhaka' }, items: [{ variant_id: v, quantity: 2 }],
    })).order.id;
    const flag = (id: string) => t.admin('POST', `/admin/orders/${id}/flags`, { type: 'customer_not_answering', note: 'No answer twice' });
    type D = { order: { stage: string; status: string; settled_at: string | null; total: number }; economics: { courier_cost: number } };
    const get = async (id: string) => body<D>(await t.admin('GET', `/admin/orders/${id}`));
    const resolve = (id: string, b: Record<string, unknown>) => t.admin('POST', `/admin/orders/${id}/resolve`, b);

    // Flagged: its own stage; resolved back to work, it is where it was (to pack).
    const a = await take();
    await flag(a);
    assert.equal((await get(a)).order.stage, 'flagged');
    assert.deepEqual(body<{ orders: { id: string }[] }>(await t.admin('GET', '/admin/orders?stage=flagged')).orders.map((o) => o.id).includes(a), true);
    body(await resolve(a, { outcome: 'return', note: 'Customer called back' }));
    assert.equal((await get(a)).order.stage, 'to_pack');

    // Delivered directly: packed, delivered, the cost recorded as the courier charge, the cash recorded, settled.
    await flag(a);
    const before = (await variantStock(v)).stock_on_hand;
    body(await resolve(a, { outcome: 'delivered', delivery_cost: 90, payment: { amount: Number((await get(a)).order.total), method: 'cash' } }));
    const d = await get(a);
    assert.deepEqual([d.order.status, d.order.stage, d.economics.courier_cost], ['completed', 'settled', 90]);
    assert.equal((await variantStock(v)).stock_on_hand, before - 2);

    // Cancelled; deleted.
    const b2 = await take();
    await flag(b2);
    body(await resolve(b2, { outcome: 'cancel', note: 'Fake order' }));
    assert.equal((await get(b2)).order.status, 'cancelled');
    const c = await take();
    await flag(c);
    assert.deepEqual(body(await resolve(c, { outcome: 'delete' })), { deleted: true });
    assert.equal((await t.admin('GET', `/admin/orders/${c}`)).statusCode, 404);

    // The row actions' bulk steps: production ready, and a parcel received back.
    const pre = await seedProduct(t, { title: 'Carved Sign', price: 2000, made_to_order: true });
    const po = body<{ order: { id: string } }>(await checkout(pre.variants[0].id)).order.id;
    await t.admin('POST', `/admin/orders/${po}/confirm`);
    assert.equal(body<{ ok: number }>(await t.admin('POST', '/admin/orders/bulk', { action: 'ready', ids: [po] })).ok, 1);
    assert.equal((await get(po)).order.stage, 'to_pack');
    const r = await take();
    const parcel = body<{ order: { parcels: { id: string }[] } }>(await t.admin('POST', `/admin/orders/${r}/parcels`, {})).order.parcels[0].id;
    await t.admin('POST', `/admin/parcels/${parcel}/ship`, {});
    await t.admin('POST', `/admin/parcels/${parcel}/mark_returning`, { reason: 'Refused' });
    assert.equal(body<{ ok: number }>(await t.admin('POST', '/admin/orders/bulk', { action: 'receive_return', then: 'cancel', ids: [r] })).ok, 1);
    assert.equal((await get(r)).order.status, 'cancelled');
  });

  it('bulk confirm reports one result per order', async () => {
    const p = await seedProduct(t, { title: 'Tray', stock: 10 });
    const a = body<{ order: { id: string } }>(await checkout(p.variants[0].id)).order.id;
    const b2 = body<{ order: { id: string } }>(await checkout(p.variants[0].id)).order.id;
    await t.admin('POST', `/admin/orders/${b2}/confirm`);
    const r = body<{ ok: number; failed: number }>(await t.admin('POST', '/admin/orders/bulk', { action: 'confirm', ids: [a, b2] }));
    assert.deepEqual([r.ok, r.failed], [1, 1]);
  });

  it('staff without permission are refused; the owner can see the profit report', async () => {
    const roles = body<{ roles: { id: string; slug: string }[] }>(await t.admin('GET', '/admin/team/roles')).roles;
    await t.admin('POST', '/admin/team/members', { email: 'packer@shop.test', name: 'Packer', password: 'password123', role_ids: [roles.find((r) => r.slug === 'packer')!.id] });
    const login = await t.app.inject({ method: 'POST', url: '/admin/auth/login', payload: { email: 'packer@shop.test', password: 'password123' } });
    const raw = login.headers['set-cookie'];
    const cookie = (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
    assert.equal((await t.app.inject({ method: 'GET', url: '/admin/accounting/dashboard', headers: { cookie } })).statusCode, 403);
    assert.equal((await t.app.inject({ method: 'GET', url: '/admin/orders', headers: { cookie } })).statusCode, 200);
    const report = body<{ totals: { orders: number }; profit: { revenue: number } }>(await t.admin('GET', '/admin/insights/sales'));
    assert.ok(report.totals.orders >= 5);
    assert.ok(report.profit.revenue >= 2050);
  });
});
