// End to end through the HTTP API: website checkout, the processing queue, couriers, money, stock and profit.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { body, editOrder, json, seedProduct, testApp, type TestApp } from './helpers.ts';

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
    body(await editOrder(t, o2.id, (w) => ({ ...w, billing: { name: 'Haque Traders', address: 'Suite 9, Motijheel C/A', district: 'Dhaka' } })));
    assert.equal(body<Detail>(await t.admin('GET', `/admin/orders/${o2.id}`)).order.billing_address, 'Suite 9, Motijheel C/A');
    body(await editOrder(t, o2.id, (w) => ({ ...w, billing: null })));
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
    body(await editOrder(t, o.id, (w) => ({ ...w, customer: { ...w.customer, alt_phone: null } })));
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

    // The invoice link too: the storefront's invoice page, with the lines and the money (and nothing for a wrong id).
    const inv = body<{ invoice: { sms: string; inbox: string; sent: boolean; link: string } }>(await t.admin('POST', `/admin/orders/${o.id}/send-invoice`)).invoice;
    assert.deepEqual([inv.sent, inv.link], [true, `http://shop.test/invoice/${o.id}`]);
    assert.ok(decodeURIComponent(texts[texts.length - 1].replace(/\+/g, ' ')).includes('invoice'));
    const page = body<{ invoice: { display_id: number; items: { title: string }[]; total: string; due: string; shipping_address: string }; store: { name: string } }>(await t.store('GET', `/store/orders/${o.id}/invoice`));
    assert.deepEqual([page.invoice.items.map((i) => i.title), page.invoice.shipping_address], [['Rope Basket', 'Gift wrap'], 'Kalabagan, Road 2']);
    assert.ok(body<{ order: { invoice_sent_at: string } }>(await t.admin('GET', `/admin/orders/${o.id}`)).order.invoice_sent_at);
    assert.equal((await t.store('GET', '/store/orders/ord_NOPE/invoice')).statusCode, 404);

    // No SMS gateway and no chat: in bulk it says why it wasn't sent.
    (t.ctx.config.secrets as { smsApiKey?: string }).smsApiKey = undefined;
    await t.ctx.db.query(`UPDATE orders SET conversation_id = NULL WHERE id = $1`, [o.id]);
    const bulk = body<{ ok: number; results: { ok: boolean; message?: string }[] }>(await t.admin('POST', '/admin/orders/bulk', { action: 'send_tracking', ids: [o.id] }));
    assert.equal(bulk.ok, 0);
    assert.match(bulk.results[0].message ?? '', /SMS not set up/);
  });

  it('edits an order as a whole: items, kind, charges, customer and addresses; the money parts until it is packed', async () => {
    const a = (await seedProduct(t, { title: 'Jute Mat', price: 800, stock: 5 })).variants[0].id;
    const cup = (await seedProduct(t, { title: 'Clay Cup', price: 300, stock: 1 })).variants[0].id;
    type D = {
      order: { id: string; status: string; order_type: string; subtotal: number; shipping_total: number; discount_total: number; total: number; customer_id: string;
        shipping_address: string; items: { allocated: boolean }[]; events: { kind: string; data: Record<string, unknown> }[] };
      edit_locks: { items: string | null; details: string | null }; changed: string[];
    };
    const o = body<D>(await t.admin('POST', '/admin/orders', { source: 'facebook', customer: { name: 'Nadia', phone: '01766000111' },
      shipping: { address: 'Dhanmondi 27', district: 'Dhaka' }, items: [{ variant_id: a, quantity: 1 }], shipping_total: 100 })).order;
    const now = { source: 'facebook', customer: { name: 'Nadia', phone: '01766000111' }, shipping: { address: 'Dhanmondi 27', district: 'Dhaka' },
      items: [{ variant_id: a, quantity: 1, unit_price: 800 }] as Record<string, unknown>[], shipping_total: 100, discount_total: 0, order_type: null as string | null };
    const update = async (patch: Partial<typeof now>) => { Object.assign(now, patch); return t.admin('POST', `/admin/orders/${o.id}/update`, now); };

    // Sent back as it is: nothing written, nothing logged.
    assert.deepEqual(body<D>(await update({})).changed, []);

    // Confirmed: the customer, items and charges change in one go, logged once; the kind follows the items; stock follows too.
    let d = body<D>(await update({ customer: { name: 'Nadia Islam', phone: '01766000111' }, shipping_total: 150, discount_total: 100,
      items: [{ variant_id: a, quantity: 2, unit_price: 750 }, { title: 'Gift wrap', quantity: 1, unit_price: 50 }] }));
    assert.deepEqual(d.changed, ['customer_name', 'items', 'order_type', 'shipping_total', 'discount_total']);
    assert.deepEqual([d.order.order_type, Number(d.order.subtotal), Number(d.order.total), d.order.status], ['mixed', 1550, 1600, 'confirmed']);
    assert.equal((await variantStock(a)).stock_reserved, 2);
    const last = d.order.events.at(-1)!;
    assert.deepEqual([last.kind, last.data.total_from, last.data.total_to], ['edited', 900, 1600]);

    // A line the shelf can't cover: taken unallocated, and the order goes back to "to confirm"; the old stock goes back.
    d = body<D>(await update({ items: [{ variant_id: cup, quantity: 2, unit_price: 300 }] }));
    assert.deepEqual([d.order.order_type, d.order.status, d.order.items[0].allocated], ['ready_stock', 'pending', false]);
    assert.equal((await variantStock(a)).stock_reserved, 0);

    // Staff make it a pre-order: made, not taken off the shelf.
    d = body<D>(await update({ order_type: 'pre_order' }));
    assert.deepEqual([d.changed, d.order.order_type], [['order_type'], 'pre_order']);

    // A new number is another customer.
    d = body<D>(await update({ order_type: null, items: [{ variant_id: a, quantity: 1, unit_price: 800 }], customer: { name: 'Nadia Islam', phone: '01766000222' } }));
    assert.notEqual(d.order.customer_id, o.customer_id);
    assert.equal((await t.admin('POST', `/admin/orders/${o.id}/update`, { ...now, customer: { name: 'X', phone: '123' } })).json().error, 'invalid_phone');

    // Packed: the items and charges are locked (and say why); the address can still be fixed.
    await t.admin('POST', `/admin/orders/${o.id}/confirm`);
    await t.admin('POST', `/admin/orders/${o.id}/parcels`, {});
    d = body<D>(await t.admin('GET', `/admin/orders/${o.id}`));
    assert.match(d.edit_locks.items ?? '', /packed/i);
    assert.equal(d.edit_locks.details, null);
    const locked = await update({ items: [{ variant_id: a, quantity: 3, unit_price: 800 }] });
    assert.deepEqual([locked.statusCode, locked.json().error], [409, 'items_locked']);
    d = body<D>(await update({ items: [{ variant_id: a, quantity: 1, unit_price: 800 }], shipping: { address: 'Dhanmondi 27, Flat 4B', district: 'Dhaka' } }));
    assert.deepEqual([d.changed, d.order.shipping_address], [['shipping_address'], 'Dhanmondi 27, Flat 4B']);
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

    // Flagged: it keeps its stage (to pack) and is in Issues (and the older stage=flagged link); back to work just
    // clears the flag.
    const a = await take();
    await flag(a);
    assert.equal((await get(a)).order.stage, 'to_pack');
    assert.deepEqual(body<{ orders: { id: string }[] }>(await t.admin('GET', '/admin/orders?stage=flagged')).orders.map((o) => o.id).includes(a), true);
    assert.deepEqual(body<{ orders: { id: string }[] }>(await t.admin('GET', '/admin/orders?issue=open&limit=200')).orders.map((o) => o.id).includes(a), true);
    assert.deepEqual(body<{ orders: { id: string }[] }>(await t.admin('GET', '/admin/orders?stage=to_pack&limit=200')).orders.map((o) => o.id).includes(a), true);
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

  it('returns and exchanges from a flag: refused at the door, denied, wrong item, damaged, unwanted, compensation; delivered orders can be corrected', async () => {
    const vase = (await seedProduct(t, { title: 'Glazed Vase', price: 1000, cost: 400, stock: 20 })).variants[0].id;
    const bowl = (await seedProduct(t, { title: 'Glazed Bowl', price: 600, cost: 200, stock: 20 })).variants[0].id;
    type D = {
      order: { id: string; display_id: number; stage: string; status: string; payment_status: string; total: number; kept_amount: number; customer_id: string; replaced_by_order_id: string | null;
        items: { id: string; variant_id: string; quantity: number; delivered_quantity: number; returned_quantity: number }[];
        returns: { id: string; status: string; kind: string; write_off: boolean; damaged: boolean; refund_amount: number; replacement_display_id: number | null }[];
        flags: { status: string; resolution_note: string | null }[] };
      money: { refundable: number; outstanding: number }; edit_locks: { items: string | null; correction: boolean };
    };
    const get = async (id: string) => body<D>(await t.admin('GET', `/admin/orders/${id}`));
    const resolve = (id: string, b: Record<string, unknown>) => t.admin('POST', `/admin/orders/${id}/resolve`, b);
    // An order out with the courier (or delivered, COD collected).
    const out = async (deliver: boolean, phone = '01766000444') => {
      const id = body<{ order: { id: string } }>(await t.admin('POST', '/admin/orders', { source: 'facebook', customer: { name: 'Tania', phone },
        shipping: { address: 'Uttara 7', district: 'Dhaka' }, items: [{ variant_id: vase, quantity: 1 }, { variant_id: bowl, quantity: 2 }], shipping_total: 100 })).order.id;
      const parcel = body<{ order: { parcels: { id: string }[] } }>(await t.admin('POST', `/admin/orders/${id}/parcels`, {})).order.parcels[0].id;
      await t.admin('POST', `/admin/parcels/${parcel}/ship`, {});
      if (deliver) await t.admin('POST', `/admin/parcels/${parcel}/deliver`, {});
      return { id, parcel };
    };

    // The new flag type is offered, and a completed order with a flag needs action in Issues.
    const types = body<{ orders: { flag_types: { key: string }[] } }>(await t.admin('GET', '/admin/settings/orders')).orders.flag_types.map((x) => x.key);
    assert.ok(types.includes('customer_return'));
    const w = await out(true);
    assert.equal((await get(w.id)).order.status, 'completed');
    await t.admin('POST', `/admin/orders/${w.id}/flags`, { type: 'customer_return', note: 'Wants the bowls back' });
    assert.ok(body<{ orders: { id: string }[] }>(await t.admin('GET', '/admin/orders?issue=open&limit=200')).orders.some((o) => o.id === w.id));

    // Refused at the door, paying the delivery charge: it comes back; received, the stock returns and the order is
    // cancelled, the ৳100 kept (not owed back).
    const r = await out(false);
    const vaseBefore = (await variantStock(vase)).stock_on_hand;
    await t.admin('POST', `/admin/orders/${r.id}/flags`, { type: 'courier_issue' });
    body(await resolve(r.id, { outcome: 'send_back', reason: 'refused', paid: { amount: 100, method: 'cod' } }));
    let d = await get(r.id);
    assert.deepEqual([d.order.stage, Number(d.order.kept_amount), d.order.flags[0].status], ['returning', 100, 'resolved']);
    await t.admin('POST', `/admin/parcels/${r.parcel}/receive_return`, { then: 'cancel' });
    d = await get(r.id);
    assert.deepEqual([d.order.status, d.order.payment_status, d.money.refundable], ['cancelled', 'paid', 0]);
    assert.equal((await variantStock(vase)).stock_on_hand, vaseBefore + 1);

    // Denies ordering: back it comes, nothing paid, and the number is blocked from website orders.
    const f = await out(false, '01766000555');
    body(await resolve(f.id, { outcome: 'send_back', reason: 'denied', block: true }));
    d = await get(f.id);
    assert.equal(d.order.stage, 'returning');
    assert.equal((await t.ctx.db.query<{ is_blocked: boolean }>('SELECT is_blocked FROM customers WHERE id = $1', [d.order.customer_id])).rows[0].is_blocked, true);

    // Wrong item sent: it comes back, the right one goes out free as a linked replacement; the order waits in Coming
    // back until the wrong one arrives.
    const x = await out(true);
    const xi = (await get(x.id)).order.items;
    const ex = body<D>(await resolve(x.id, { outcome: 'take_back', kind: 'wrong_item', items: [{ order_item_id: xi[0].id, quantity: 1 }], remedy: 'replace',
      replacement: { items: [{ variant_id: vase, quantity: 1 }], free: true, delivery_charge: 0 } })).order;
    assert.equal(ex.stage, 'returning');
    assert.equal(ex.returns[0].kind, 'wrong_item');
    const repl = (await get(ex.replaced_by_order_id!)).order;
    assert.deepEqual([Number(repl.total), repl.stage, ex.returns[0].replacement_display_id], [0, 'to_pack', repl.display_id]);
    const back = body<D>(await t.admin('POST', `/admin/returns/${ex.returns[0].id}/receive`, { damaged: false })).order;
    assert.deepEqual([back.stage, back.items[0].returned_quantity], ['delivered', 1]); // no longer coming back

    // Damaged: comes back written off, the refund paid once it's back.
    const g = await out(true);
    const gi = (await get(g.id)).order.items;
    const bowlBefore = (await variantStock(bowl)).stock_on_hand;
    let gd = body<D>(await resolve(g.id, { outcome: 'take_back', kind: 'damaged', items: [{ order_item_id: gi[1].id, quantity: 1 }], write_off: true,
      remedy: 'refund', refund: { amount: 600, method: 'bkash', when: 'on_receipt' } })).order;
    assert.deepEqual([gd.returns[0].write_off, Number(gd.returns[0].refund_amount)], [true, 600]);
    gd = body<D>(await t.admin('POST', `/admin/returns/${gd.returns[0].id}/receive`, { damaged: true })).order;
    const gm = await get(g.id);
    // ৳600 back: the bill is ৳600 less and ৳600 refunded, so what they paid matches it (nothing owed either way).
    assert.deepEqual([gd.returns[0].damaged, gm.money.refundable, gm.money.outstanding], [true, Number(gm.order.total), 0]);
    assert.equal((await variantStock(bowl)).stock_on_hand, bowlBefore); // came back, written off

    // The customer returns the bowls (the flag from before): refunded now, resolved.
    const wi = (await get(w.id)).order.items;
    body(await resolve(w.id, { outcome: 'take_back', kind: 'unwanted', items: [{ order_item_id: wi[1].id, quantity: 2 }], received: true,
      remedy: 'refund', refund: { amount: 1200, method: 'cash', when: 'now' } }));
    d = await get(w.id);
    // ৳1,200 back: the bill down by it and the same refunded; what they paid matches the bill.
    assert.deepEqual([d.order.items[1].returned_quantity, d.order.flags[0].status, d.money.refundable, d.money.outstanding], [2, 'resolved', Number(d.order.total), 0]);

    // At the door, one of the two bowls damaged: they keep the vase and the good bowl (paying the courier ৳1,700 with
    // the delivery), the damaged bowl comes back and its replacement goes out charged (it was never paid for); what
    // they didn't pay for on this order is let go.
    const dd = await out(false, '01766000666');
    const ddi = (await get(dd.id)).order.items;
    const de = body<D>(await resolve(dd.id, { outcome: 'take_back', kind: 'damaged', at_door: { collected: 1700 }, items: [{ order_item_id: ddi[1].id, quantity: 1 }],
      write_off: true, replacement: { items: [{ variant_id: bowl, quantity: 1, unit_price: 600 }], free: false, delivery_charge: 0 }, waive: 600 })).order;
    const dm = await get(dd.id);
    assert.deepEqual([de.stage, de.returns[0].kind, dm.money.refundable, Number(dm.order.total)], ['returning', 'damaged', 1700, 1700]);
    assert.equal(Number((await get(de.replaced_by_order_id!)).order.total), 600);

    // Wants an exchange: the vase for another colour (the bowl, here), paying the difference.
    const ee = await out(true, '01766000777');
    const eei = (await get(ee.id)).order.items;
    const ex2 = body<D>(await resolve(ee.id, { outcome: 'take_back', kind: 'exchange', items: [{ order_item_id: eei[1].id, quantity: 1 }],
      replacement: { items: [{ variant_id: vase, quantity: 1, unit_price: 400 }], free: false, delivery_charge: 100 } })).order;
    assert.equal(ex2.returns[0].kind, 'exchange');
    assert.equal(Number((await get(ex2.replaced_by_order_id!)).order.total), 500);

    // Compensation: they keep it, ৳200 back.
    const c = await out(true);
    body(await resolve(c.id, { outcome: 'compensate', amount: 200, method: 'bkash' }));
    const cc = await get(c.id);
    assert.deepEqual([cc.money.refundable, cc.money.outstanding], [Number(cc.order.total), 0]); // the bill ৳200 less, ৳200 refunded

    // A delivered order entered with the wrong item is corrected: the recorded vase goes back on the shelf, the bowl
    // that really went comes off it; the parcel stays delivered.
    const k = await out(true);
    const kd = await get(k.id);
    assert.deepEqual([kd.edit_locks.items, kd.edit_locks.correction], [null, true]);
    const [v0, b0] = [(await variantStock(vase)).stock_on_hand, (await variantStock(bowl)).stock_on_hand];
    const fixed = body<D & { changed: string[] }>(await t.admin('POST', `/admin/orders/${k.id}/update`, { source: 'facebook', customer: { name: 'Tania', phone: '01766000444' },
      shipping: { address: 'Uttara 7', district: 'Dhaka' }, items: [{ variant_id: bowl, quantity: 3, unit_price: 600 }], shipping_total: 100, discount_total: 0 }));
    assert.deepEqual(fixed.changed, ['items']);
    assert.deepEqual([(await variantStock(vase)).stock_on_hand, (await variantStock(bowl)).stock_on_hand], [v0 + 1, b0 - 1]);
    assert.deepEqual([fixed.order.items[0].delivered_quantity, Number(fixed.order.total)], [3, 1900]);
    // Not while it's with the courier.
    const s2 = await out(false);
    assert.match((await get(s2.id)).edit_locks.items ?? '', /courier/);

    // The Issues view: what needs action (the denied parcel still coming back), and the logs with their latest event.
    type L = { orders: { id: string; issue_event: { kind: string } | null }[] };
    const issue = async (i: string) => body<L>(await t.admin('GET', `/admin/orders?issue=${i}&limit=200`)).orders;
    assert.ok((await issue('open')).some((o) => o.id === f.id));
    // Back with us but its return charge not settled yet: still needs action; settled, it leaves.
    assert.ok((await issue('open')).some((o) => o.id === r.id));
    await t.admin('POST', `/admin/orders/${r.id}/settle`, {});
    assert.ok(!(await issue('open')).some((o) => o.id === r.id));
    const ret = (await issue('returns')).find((o) => o.id === r.id);
    assert.equal(ret?.issue_event?.kind, 'return_received');
    assert.ok((await issue('cancelled')).some((o) => o.id === r.id));
    assert.ok((await issue('exchanges')).some((o) => o.id === x.id));
    assert.equal((await issue('resolved')).find((o) => o.id === w.id)?.issue_event?.kind, 'flag_resolved');
    const counts = body<{ issues: Record<string, number> }>(await t.admin('GET', '/admin/orders/processing'));
    assert.ok(counts.issues.open >= 1 && counts.issues.exchanges >= 1);
  });

  it('dispatched straight from to pack: packed (own delivery) and sent out in one step', async () => {
    const v = (await seedProduct(t, { title: 'Cane Basket', stock: 5 })).variants[0].id;
    const o = body<{ order: { id: string } }>(await t.admin('POST', '/admin/orders', { source: 'phone', customer: { name: 'Lima', phone: '01755000999' },
      shipping: { address: 'Mohammadpur', district: 'Dhaka' }, items: [{ variant_id: v, quantity: 2 }] })).order.id;
    assert.equal(body<{ ok: number }>(await t.admin('POST', '/admin/orders/bulk', { action: 'ship', ids: [o] })).ok, 1);
    const d = body<{ order: { stage: string; parcels: { status: string; courier: string }[] } }>(await t.admin('GET', `/admin/orders/${o}`)).order;
    assert.deepEqual([d.stage, d.parcels.map((p) => [p.status, p.courier])], ['in_transit', [['shipped', 'manual']]]);
    assert.equal((await variantStock(v)).stock_on_hand, 3);
  });

  it('a hold needs a reason; delivery timing: early, later from a day, or on a set day', async () => {
    const v = (await seedProduct(t, { title: 'Reed Mat', stock: 5 })).variants[0].id;
    type D = { order: { id: string; on_hold: boolean; hold_reason: string | null; delivery_timing: string | null; delivery_date: string | null } };
    const o = body<D>(await t.admin('POST', '/admin/orders', { source: 'phone', customer: { name: 'Mou', phone: '01755000888' }, shipping: { address: 'Banani', district: 'Dhaka' },
      items: [{ variant_id: v, quantity: 1 }], delivery_timing: 'on_date', delivery_date: '2026-12-12' })).order;
    assert.deepEqual([o.delivery_timing, o.delivery_date], ['on_date', '2026-12-12']);
    assert.equal((await t.admin('POST', `/admin/orders/${o.id}/hold`, { hold: true })).json().error, 'reason_required');
    assert.equal(body<{ results: { error?: string }[] }>(await t.admin('POST', '/admin/orders/bulk', { action: 'hold', ids: [o.id] })).results[0].error, 'reason_required');
    const held = body<D>(await t.admin('POST', `/admin/orders/${o.id}/hold`, { hold: true, reason: 'Customer travelling' })).order;
    assert.deepEqual([held.on_hold, held.hold_reason], [true, 'Customer travelling']);
    assert.equal((await t.admin('POST', `/admin/orders/${o.id}/delivery-timing`, { timing: 'on_date' })).json().error, 'date_required');
    const early = body<D>(await t.admin('POST', `/admin/orders/${o.id}/delivery-timing`, { timing: 'early', date: '2026-12-20' })).order;
    assert.deepEqual([early.delivery_timing, early.delivery_date], ['early', null]);
    const later = body<D>(await t.admin('POST', `/admin/orders/${o.id}/delivery-timing`, { timing: 'later', date: '2026-12-20' })).order;
    assert.deepEqual([later.delivery_timing, later.delivery_date], ['later', '2026-12-20']);
    const listed = body<{ orders: { id: string; delivery_timing: string }[] }>(await t.admin('GET', '/admin/orders?limit=200')).orders.find((x) => x.id === o.id);
    assert.equal(listed?.delivery_timing, 'later');
    assert.equal(body<D>(await t.admin('POST', `/admin/orders/${o.id}/delivery-timing`, { timing: null })).order.delivery_timing, null);
  });

  it('issues: solved once nothing is left under way; flags and cancelling follow the order; a refusal keeps the advance', async () => {
    const v = (await seedProduct(t, { title: 'Jute Rug', price: 900, stock: 20 })).variants[0].id;
    type Solved = { type: string; note: string | null } | null;
    type D = { order: { id: string; stage: string; status: string; payment_status: string; kept_amount: number; issue_solved: Solved; parcels: { id: string; actions: string[] }[];
      flags: { status: string; resolution_note: string | null }[]; events: { kind: string; data: { note?: string } }[] }; actions: string[]; money: { refundable: number } };
    const get = async (id: string) => body<D>(await t.admin('GET', `/admin/orders/${id}`));
    const take = async (extra: Record<string, unknown> = {}) => body<D>(await t.admin('POST', '/admin/orders', { source: 'phone', customer: { name: 'Nila', phone: '01755000777' },
      shipping: { address: 'Badda', district: 'Dhaka' }, items: [{ variant_id: v, quantity: 1 }], shipping_total: 100, ...extra })).order.id;
    const flag = (id: string, type = 'customer_not_answering') => t.admin('POST', `/admin/orders/${id}/flags`, { type, note: 'No answer' });
    const resolve = (id: string, b: Record<string, unknown>) => t.admin('POST', `/admin/orders/${id}/resolve`, b);
    const listed = async (id: string) => body<{ orders: { id: string; issue_solved: Solved }[] }>(await t.admin('GET', '/admin/orders?limit=200')).orders.find((o) => o.id === id);

    // Back to work: "Issue solved", on the order page and in the list.
    const a = await take();
    assert.equal((await get(a)).order.issue_solved, null);
    await flag(a);
    assert.equal((await listed(a))?.issue_solved, null); // flagged: not solved yet
    body(await resolve(a, { outcome: 'return', note: 'Called back' }));
    assert.equal((await get(a)).order.issue_solved?.note, 'Resolved: Called back');
    assert.equal((await listed(a))?.issue_solved?.type, 'customer_not_answering');

    // A return is solved once the goods are back, not while they're coming.
    const r = await take();
    const parcel = body<D>(await t.admin('POST', `/admin/orders/${r}/parcels`, {})).order.parcels[0].id;
    await t.admin('POST', `/admin/parcels/${parcel}/ship`, {});
    await t.admin('POST', `/admin/parcels/${parcel}/deliver`, {});
    await flag(r, 'customer_return');
    const item = body<{ order: { items: { id: string }[] } }>(await t.admin('GET', `/admin/orders/${r}`)).order.items[0].id;
    body(await resolve(r, { outcome: 'take_back', kind: 'unwanted', items: [{ order_item_id: item, quantity: 1 }] }));
    let d = await get(r);
    assert.deepEqual([d.order.stage, d.order.issue_solved], ['returning', null]);
    // Delivered goods can't be cancelled (or sent back as a refusal): they're taken back.
    assert.equal(d.actions.includes('cancel'), false);
    assert.equal((await t.admin('POST', `/admin/orders/${r}/cancel`, { refund_later: true })).statusCode, 409);
    assert.equal((await resolve(r, { outcome: 'send_back', reason: 'refused' })).json().error, 'delivered');
    const ret = body<{ order: { returns: { id: string }[] } }>(await t.admin('GET', `/admin/orders/${r}`)).order.returns[0].id;
    await t.admin('POST', `/admin/returns/${ret}/receive`, { damaged: false });
    assert.ok((await get(r)).order.issue_solved);

    // Cancelled from the resolve center: the flag says so, on the timeline too; a cancelled order can't be flagged
    // again, nor its flags reopened.
    const c = await take();
    await flag(c);
    body(await resolve(c, { outcome: 'cancel', note: 'Fake order' }));
    d = await get(c);
    assert.equal(d.order.flags[0].resolution_note, 'Cancelled: Fake order');
    assert.ok(d.order.events.some((e) => e.kind === 'flag_resolved' && e.data.note === 'Cancelled: Fake order'));
    assert.equal((await flag(c)).json().error, 'cancelled');
    const fid = (await t.ctx.db.query<{ id: string }>('SELECT id FROM order_flags WHERE order_id = $1', [c])).rows[0].id;
    assert.equal((await t.admin('POST', `/admin/flags/${fid}`, { resolve: false })).json().error, 'cancelled');

    // On hold: it can't be dispatched (the parcel's buttons say so too) until the hold is released.
    const h = await take();
    const hp = body<D>(await t.admin('POST', `/admin/orders/${h}/parcels`, {})).order.parcels[0].id;
    const held = body<D>(await t.admin('POST', `/admin/orders/${h}/hold`, { hold: true, reason: 'Customer travelling' }));
    assert.equal(held.order.parcels[0].actions.includes('ship'), false);
    assert.equal((await t.admin('POST', `/admin/parcels/${hp}/ship`, {})).json().error, 'on_hold');
    assert.equal(body<{ results: { error?: string }[] }>(await t.admin('POST', '/admin/orders/bulk', { action: 'ship', ids: [h] })).results[0].error, 'on_hold');
    await t.admin('POST', `/admin/orders/${h}/hold`, { hold: false });
    assert.equal((await t.admin('POST', `/admin/parcels/${hp}/ship`, {})).statusCode, 200);

    // Refused at the door after paying the delivery charge up front: the advance is kept (nothing owed back) ...
    const k = await take({ payment_method: 'cod', advance: { amount: 100, method: 'bkash' } });
    const kp = body<D>(await t.admin('POST', `/admin/orders/${k}/parcels`, {})).order.parcels[0].id;
    await t.admin('POST', `/admin/parcels/${kp}/ship`, {});
    body(await resolve(k, { outcome: 'send_back', reason: 'refused' }));
    await t.admin('POST', `/admin/parcels/${kp}/receive_return`, { then: 'cancel' });
    d = await get(k);
    assert.deepEqual([d.order.status, d.order.payment_status, d.money.refundable], ['cancelled', 'paid', 0]);
    // ... unless they're to get it back.
    const k2 = await take({ payment_method: 'cod', advance: { amount: 100, method: 'bkash' } });
    const kp2 = body<D>(await t.admin('POST', `/admin/orders/${k2}/parcels`, {})).order.parcels[0].id;
    await t.admin('POST', `/admin/parcels/${kp2}/ship`, {});
    body(await resolve(k2, { outcome: 'send_back', reason: 'refused', keep_advance: false }));
    await t.admin('POST', `/admin/parcels/${kp2}/receive_return`, { then: 'cancel' });
    d = await get(k2);
    assert.deepEqual([d.order.payment_status, d.money.refundable], ['refund_due', 100]);
  });

  it('paste to fill: a confirmation message is read into the form (English, Bangla, unlabelled); a screenshot needs the AI', async () => {
    const mug = (await seedProduct(t, { title: 'Indigo Stoneware Mug', variants: [{ title: 'Small', price: 450, stock: 5 }, { title: 'Large', price: 550, stock: 5 }] })).variants;
    const runner = (await seedProduct(t, { title: 'Block Print Table Runner', price: 1200, stock: 4 })).variants[0].id;
    type Fill = { customer: { name: string | null; phone: string | null; alt_phone: string | null }; shipping: { address: string | null; area: string | null; district: string | null };
      items: { variant_id: string; quantity: number; unit_price: number }[]; unmatched: string[]; customer_note: string | null; delivery_charge: number | null;
      advance: { amount: number; method: string; reference: string | null } | null };
    const read = async (text: string) => body<{ fill: Fill; via: string }>(await t.admin('POST', '/admin/orders/read-paste', { text }));

    const en = await read(`Order confirmed ✅
👤 Name: Sumaiya Rahman
📞 Phone: 01711-500101
Alt number: 01911500101
🏠 Address: House 12, Road 5, Mohakhali DOHS
District: Dhaka
🛍 Product: Indigo Stoneware Mug (Large) x2, Block Print Table Runner
Delivery charge: 80
Advance: 200 bKash TrxID 9XK2LM4PQ1
Note: Call before 6pm`);
    assert.equal(en.via, 'rules');
    assert.deepEqual(en.fill.customer, { name: 'Sumaiya Rahman', phone: '01711500101', alt_phone: '01911500101' });
    assert.deepEqual([en.fill.shipping.address, en.fill.shipping.district, en.fill.shipping.area], ['House 12, Road 5, Mohakhali DOHS', 'Dhaka', 'Mohakhali DOHS']);
    assert.deepEqual(en.fill.items.map((i) => [i.variant_id, i.quantity, i.unit_price]), [[mug.find((v) => v.title === 'Large')!.id, 2, 550], [runner, 1, 1200]]);
    assert.deepEqual([en.fill.delivery_charge, en.fill.advance, en.fill.customer_note], [80, { amount: 200, method: 'bkash', reference: '9XK2LM4PQ1' }, 'Call before 6pm']);

    const bn = await read(`নাম: রহিমা আক্তার
মোবাইল: ০১৭১২৩৪৫৬০১
ঠিকানা: বাসা ৭, রোড ২, মিরপুর ১০, ঢাকা
প্রোডাক্ট: Indigo Stoneware Mug Small ২টি
Silk Scarf`);
    assert.deepEqual([bn.fill.customer.name, bn.fill.customer.phone, bn.fill.shipping.district, bn.fill.shipping.area], ['রহিমা আক্তার', '01712345601', 'Dhaka', 'Mirpur']);
    assert.deepEqual(bn.fill.items.map((i) => [i.variant_id, i.quantity]), [[mug.find((v) => v.title === 'Small')!.id, 2]]);

    // No labels at all: the number, the name beside it, the address line, the products named.
    const plain = await read(`Tania Akter
01766000444
Flat 3B, Sector 7, Uttara, Dhaka
2 x block print table runner`);
    assert.deepEqual([plain.fill.customer.name, plain.fill.customer.phone, plain.fill.shipping.address, plain.fill.shipping.district],
      ['Tania Akter', '01766000444', 'Flat 3B, Sector 7, Uttara, Dhaka', 'Dhaka']);
    assert.deepEqual(plain.fill.items.map((i) => [i.variant_id, i.quantity]), [[runner, 2]]);
    // An outside-Dhaka address: the district named in it.
    assert.equal((await read('Name: Rafi\nPhone 01812345678\nAddress: Kazir Dewri, Chittagong')).fill.shipping.district, 'Chattogram');
    // A product the shop doesn't have is said, not guessed.
    assert.deepEqual((await read('Name: Rafi\nPhone: 01812345678\nProduct: Bamboo Lamp')).fill.unmatched, ['Bamboo Lamp']);
    const mixed = await read('Name: Rafi\nPhone: 01812345678\nProduct: Block Print Table Runner x2, Bamboo Lamp');
    assert.deepEqual([mixed.fill.items.map((i) => [i.variant_id, i.quantity]), mixed.fill.unmatched], [[[runner, 2]], ['Bamboo Lamp']]);

    // A screenshot needs the AI (not configured here).
    assert.equal((await t.admin('POST', '/admin/orders/read-paste', { image: { data: 'aGVsbG8=', media_type: 'image/png' } })).json().error, 'ai_not_configured');
  });

  it('the edges: a delivery the courier reverses, a booking left at the courier, a courier that can\'t book, a deleted replacement', async () => {
    const v = (await seedProduct(t, { title: 'Sitalpati Mat', price: 700, stock: 20 })).variants[0].id;
    type D = { order: { id: string; status: string; stage: string; payment_status: string; replaced_by_order_id: string | null; parcels: { id: string; status: string }[];
      events: { kind: string; data: Record<string, unknown> }[] }; money: { refundable: number } };
    const get = async (id: string) => body<D>(await t.admin('GET', `/admin/orders/${id}`));
    const take = async () => body<D>(await t.admin('POST', '/admin/orders', { source: 'phone', customer: { name: 'Shila', phone: '01755000666' },
      shipping: { address: 'Rampura, Road 3', district: 'Dhaka' }, items: [{ variant_id: v, quantity: 1 }], shipping_total: 60 })).order.id;
    const deliver = async () => {
      const id = await take();
      const parcel = body<D>(await t.admin('POST', `/admin/orders/${id}/parcels`, {})).order.parcels[0].id;
      await t.admin('POST', `/admin/parcels/${parcel}/ship`, {});
      await t.admin('POST', `/admin/parcels/${parcel}/deliver`, {});
      return { id, parcel };
    };

    // The courier reverses a delivery on a completed order: the cash it was to collect never came (it comes off); back
    // with us, it's cancelled with nothing owed either way ...
    const a = await deliver();
    assert.equal((await get(a.id)).order.status, 'completed');
    await t.admin('POST', `/admin/parcels/${a.parcel}/mark_returning`, { reason: 'Courier: returned' });
    await t.admin('POST', `/admin/parcels/${a.parcel}/receive_return`, { then: 'cancel' });
    let d = await get(a.id);
    assert.deepEqual([d.order.status, d.order.payment_status, d.money.refundable], ['cancelled', 'not_paid', 0]);
    assert.equal(d.order.stage, 'returning'); // its return charge is still to settle
    // ... or it goes out again, with the cash to collect again.
    const b = await deliver();
    await t.admin('POST', `/admin/parcels/${b.parcel}/mark_returning`, { reason: 'Courier: returned' });
    await t.admin('POST', `/admin/parcels/${b.parcel}/receive_return`, { then: 'resend' });
    assert.deepEqual([(await get(b.id)).order.status, (await get(b.id)).order.stage], ['confirmed', 'to_pack']);
    const again = body<{ order: { parcels: { status: string; cod_amount: number }[] } }>(await t.admin('POST', `/admin/orders/${b.id}/parcels`, {})).order.parcels.find((p) => p.status === 'packed')!;
    assert.equal(Number(again.cod_amount), 760);

    // Cancelling an order booked with a courier says the booking is still there.
    const c = await take();
    const cp = body<D>(await t.admin('POST', `/admin/orders/${c}/parcels`, {})).order.parcels[0].id;
    await t.ctx.db.query(`UPDATE fulfillments SET courier = 'steadfast', consignment_id = 'C777', booked_at = now() WHERE id = $1`, [cp]);
    body(await t.admin('POST', `/admin/orders/${c}/cancel`, { refund_later: true }));
    assert.deepEqual((await get(c)).order.events.find((e) => e.kind === 'cancelled')?.data.booking_left, [{ courier: 'steadfast', consignment_id: 'C777' }]);

    // A courier that can't book (switched off) packs nothing.
    const e = await take();
    await t.admin('POST', '/admin/settings/couriers', { enabled: { redx: false } });
    const r = body<{ results: { error?: string }[] }>(await t.admin('POST', '/admin/orders/bulk', { action: 'pack', ids: [e], courier: 'redx' })).results[0];
    assert.equal(r.error, 'courier_disabled');
    assert.equal((await get(e)).order.parcels.length, 0);

    // A deleted replacement: the original no longer points at it.
    const x = await deliver();
    const item = body<{ order: { items: { id: string }[] } }>(await t.admin('GET', `/admin/orders/${x.id}`)).order.items[0].id;
    const ex = body<D>(await t.admin('POST', `/admin/orders/${x.id}/resolve`, { outcome: 'take_back', kind: 'exchange', items: [{ order_item_id: item, quantity: 1 }],
      replacement: { items: [{ variant_id: v, quantity: 1 }], free: true, delivery_charge: 0 } })).order;
    await t.admin('DELETE', `/admin/orders/${ex.replaced_by_order_id}?confirm=delete%20order`);
    assert.equal((await get(x.id)).order.replaced_by_order_id, null);
  });

  it('issues, the common cases: not received (its condition asked when back), cancelled while with the courier, brought back by us, a wrong product put right on the shelf', async () => {
    const p = await seedProduct(t, { title: 'Kantha Throw', variants: [{ title: 'Red', price: 1500, stock: 10 }, { title: 'Blue', price: 1500, stock: 10 }] });
    const red = p.variants.find((v) => v.title === 'Red')!.id, blue = p.variants.find((v) => v.title === 'Blue')!.id;
    type D = { order: { id: string; status: string; stage: string; settled_at: string | null; items: { id: string }[]; parcels: { id: string; status: string; courier_fee: number }[];
      returns: { id: string; status: string; damaged: boolean }[]; flags: { status: string; resolution_note: string | null }[] } };
    const get = async (id: string) => body<D>(await t.admin('GET', `/admin/orders/${id}`));
    const resolve = (id: string, b: Record<string, unknown>) => t.admin('POST', `/admin/orders/${id}/resolve`, b);
    const stock = async (v: string) => (await variantStock(v)).stock_on_hand;
    const out = async (qty = 2, deliver = false) => {
      const id = body<D>(await t.admin('POST', '/admin/orders', { source: 'phone', customer: { name: 'Ruma', phone: '01755000444' }, shipping: { address: 'Mirpur 1', district: 'Dhaka' },
        items: [{ variant_id: red, quantity: qty }] })).order.id;
      const parcel = body<D>(await t.admin('POST', `/admin/orders/${id}/parcels`, {})).order.parcels[0].id;
      await t.admin('POST', `/admin/parcels/${parcel}/ship`, {});
      if (deliver) await t.admin('POST', `/admin/parcels/${parcel}/deliver`, {});
      return { id, parcel };
    };
    const comingBack = async () => body<{ orders: { id: string }[] }>(await t.admin('GET', '/admin/orders?issue=coming_back&limit=200')).orders.map((o) => o.id);

    // Didn't receive it: it comes back (in Issues → Coming back); received with one of the two damaged, that one is
    // written off and the order is cancelled.
    const a = await out(2);
    await t.admin('POST', `/admin/orders/${a.id}/flags`, { type: 'courier_issue', note: 'Customer says never ordered' });
    const before = await stock(red);
    body(await resolve(a.id, { outcome: 'send_back', reason: 'denied', note: 'Says never ordered' }));
    let d = await get(a.id);
    assert.equal(d.order.stage, 'returning');
    assert.equal(d.order.flags[0].resolution_note, 'Didn\'t receive it: coming back: Says never ordered');
    assert.ok((await comingBack()).includes(a.id));
    const item = d.order.items[0].id;
    body(await t.admin('POST', `/admin/parcels/${a.parcel}/receive_return`, { then: 'cancel', damaged: [{ order_item_id: item, quantity: 1 }] }));
    d = await get(a.id);
    assert.equal(d.order.status, 'cancelled');
    assert.equal(await stock(red), before + 1); // two back, one written off
    assert.ok(!(await comingBack()).includes(a.id));

    // Cancelled while it's with the courier: it comes back first, cancelled when received (all good).
    const b = await out(1);
    body(await resolve(b.id, { outcome: 'cancel', note: 'Customer called to cancel' }));
    assert.deepEqual([(await get(b.id)).order.status, (await get(b.id)).order.stage], ['confirmed', 'returning']);
    const sb = await stock(red);
    body(await t.admin('POST', `/admin/parcels/${b.parcel}/receive_return`, { then: 'cancel', damaged: false }));
    assert.deepEqual([(await get(b.id)).order.status, await stock(red)], ['cancelled', sb + 1]);

    // Brought back by us (our own delivery didn't go through): the trip's cost, the goods back, cancelled and settled.
    const c = await out(2);
    const sc = await stock(red);
    body(await resolve(c.id, { outcome: 'handled', how: 'returned', cost: 120, damaged: true, note: 'Nobody home twice' }));
    d = await get(c.id);
    assert.deepEqual([d.order.status, !!d.order.settled_at, Number(d.order.parcels[0].courier_fee)], ['cancelled', true, 120]);
    assert.equal(await stock(red), sc); // both back and both written off
    // Delivered by us still works (the new name for it).
    const e = await out(1);
    body(await resolve(e.id, { outcome: 'handled', how: 'delivered', cost: 80 }));
    assert.equal((await get(e.id)).order.parcels[0].status, 'delivered');

    // Wrong product sent: they ordered red, got blue. Exchanged: the shelf first says blue left and red didn't; blue
    // comes back (as blue), the red replacement goes out.
    const w = await out(1, true);
    const [r0, b0] = [await stock(red), await stock(blue)];
    const wi = (await get(w.id)).order.items[0].id;
    body(await resolve(w.id, { outcome: 'take_back', kind: 'wrong_item', items: [{ order_item_id: wi, quantity: 1, sent_variant_id: blue }],
      replacement: { items: [{ variant_id: red, quantity: 1 }], free: true, delivery_charge: 0 } }));
    assert.deepEqual([await stock(red), await stock(blue)], [r0 + 1, b0 - 1]);
    const ret = (await get(w.id)).order.returns[0].id;
    body(await t.admin('POST', `/admin/returns/${ret}/receive`, { damaged: false }));
    assert.deepEqual([await stock(red), await stock(blue)], [r0 + 1, b0]); // blue back on the shelf; red out once the replacement ships
    // They keep the wrong one (money back instead): the shelf still follows what really left.
    const k = await out(1, true);
    const [r1, b1] = [await stock(red), await stock(blue)];
    const ki = (await get(k.id)).order.items[0].id;
    body(await resolve(k.id, { outcome: 'take_back', kind: 'wrong_item', items: [], kept_wrong: [{ order_item_id: ki, quantity: 1, sent_variant_id: blue }],
      refund: { amount: 200, method: 'bkash', when: 'now' } }));
    assert.deepEqual([await stock(red), await stock(blue)], [r1 + 1, b1 - 1]);
  });

  it('a mixed case, item by item: kept with compensation, returned, exchanged, resent; each product\'s journey followed', async () => {
    const a = (await seedProduct(t, { title: 'Pottery Plate', price: 500, stock: 10 })).variants[0].id;
    const b = (await seedProduct(t, { title: 'Pottery Bowl', price: 400, stock: 10 })).variants[0].id;
    const c = (await seedProduct(t, { title: 'Pottery Cup', price: 300, stock: 10 })).variants[0].id;
    type Step = { kind: string; quantity: number; status?: string; damaged?: number; resend?: boolean; display_id?: number; stage?: string };
    type D = { order: { id: string; items: { id: string; variant_id: string }[]; returns: { id: string }[]; replaced_by_order_id: string | null;
      journey: { open: boolean; items: { id: string; steps: Step[] }[]; money: { kind: string; amount: number; note: string | null }[] } } };
    const get = async (id: string) => body<D>(await t.admin('GET', `/admin/orders/${id}`)).order;
    const id = body<D>(await t.admin('POST', '/admin/orders', { source: 'phone', customer: { name: 'Nadia', phone: '01755000555' }, shipping: { address: 'Lalmatia', district: 'Dhaka' },
      items: [{ variant_id: a, quantity: 2 }, { variant_id: b, quantity: 1 }, { variant_id: c, quantity: 1 }] })).order.id;
    const parcel = body<{ order: { parcels: { id: string }[] } }>(await t.admin('POST', `/admin/orders/${id}/parcels`, {})).order.parcels[0].id;
    await t.admin('POST', `/admin/parcels/${parcel}/ship`, {});
    await t.admin('POST', `/admin/parcels/${parcel}/deliver`, {});
    const [ia, ib, ic] = (await get(id)).items.map((i) => i.id);
    const cupBefore = (await variantStock(c)).stock_on_hand;

    // Plates: one kept (৳100 for it), one sent back. Bowl: exchanged for a good one. Cup: a new one sent, the broken one kept.
    body(await t.admin('POST', `/admin/orders/${id}/resolve`, { outcome: 'take_back', kind: 'damaged', write_off: true,
      items: [{ order_item_id: ia, quantity: 1 }, { order_item_id: ib, quantity: 1 }],
      replacement: { free: true, delivery_charge: 0, items: [{ variant_id: b, quantity: 1, replaces_item_id: ib }, { variant_id: c, quantity: 1, replaces_item_id: ic }] },
      refund: { amount: 500, method: 'bkash', when: 'on_receipt' }, compensation: { amount: 100, method: 'bkash' } }));
    let o = await get(id);
    const steps = (item: string) => o.journey.items.find((i) => i.id === item)!.steps.map((x) => `${x.kind}:${x.quantity}${x.status && x.kind !== 'replacement' ? `:${x.status}` : ''}${x.resend !== undefined ? `:${x.resend ? 'resend' : 'exchange'}` : ''}`);
    assert.equal(o.journey.open, true);
    assert.deepEqual(steps(ia), ['kept:1', 'returned:1:coming']);
    assert.deepEqual(steps(ib), ['returned:1:coming', 'replacement:1:exchange']);
    assert.deepEqual(steps(ic), ['kept:1', 'replacement:1:resend']);
    assert.ok(o.journey.money.some((m) => m.note === 'Compensation (they keep it)' && m.amount === 100));
    // Fully paid, ৳100 back: the bill is ৳100 less and ৳100 refunded; nothing shows as owed.
    const money = body<{ money: { outstanding: number } }>(await t.admin('GET', `/admin/orders/${id}`)).money;
    assert.equal(money.outstanding, 0);
    // The replacement order's lines name what they replace; the kept cup didn't move the shelf.
    const repl = body<{ order: { items: { replaces_item_id: string | null }[] } }>(await t.admin('GET', `/admin/orders/${o.replaced_by_order_id}`)).order;
    assert.deepEqual(repl.items.map((i) => i.replaces_item_id), [ib, ic]);
    assert.equal((await variantStock(c)).stock_on_hand, cupBefore);

    // In Issues → Cases, open first, with the journey.
    const cases = body<{ orders: { id: string; journey?: { open: boolean } }[] }>(await t.admin('GET', '/admin/orders?issue=cases&limit=200')).orders;
    assert.equal(cases.find((x) => x.id === id)?.journey?.open, true);

    // The plate and the old bowl arrive: the plate damaged (written off), the bowl fine.
    body(await t.admin('POST', `/admin/returns/${o.returns[0].id}/receive`, { damaged: [{ order_item_id: ia, quantity: 1 }] }));
    o = await get(id);
    const plate = o.journey.items.find((i) => i.id === ia)!.steps.find((x) => x.kind === 'returned')!;
    const bowl = o.journey.items.find((i) => i.id === ib)!.steps.find((x) => x.kind === 'returned')!;
    assert.deepEqual([plate.status, plate.damaged, bowl.status, bowl.damaged], ['back', 1, 'back', 0]);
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
