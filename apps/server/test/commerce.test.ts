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
    assert.equal(packed.order.stage, 'to_ship');

    // The courier's status sync performs the real actions: in transit ships (stock leaves), delivered collects COD.
    t.routes.unshift((url) => url.includes('status_by_cid/C123') ? json(200, { delivery_status: 'pending' }) : null);
    body(await t.admin('POST', '/admin/couriers/sync'));
    assert.deepEqual([(await variantStock(v)).stock_on_hand, (await variantStock(v)).stock_reserved], [3, 0]);
    t.routes.unshift((url) => url.includes('status_by_cid/C123') ? json(200, { delivery_status: 'delivered' }) : null);
    body(await t.admin('POST', '/admin/couriers/sync'));
    d = body(await t.admin('GET', `/admin/orders/${id}`));
    assert.equal(d.order.status, 'completed');
    assert.equal(d.order.payment_status, 'paid');

    // Profit: 2050 collected − FIFO cost 2×400 − courier 70
    const econ = body<{ economics: { revenue: number; cost_of_goods: number; courier_cost: number; profit: number } }>(await t.admin('GET', `/admin/orders/${id}`)).economics;
    assert.deepEqual([econ.revenue, econ.cost_of_goods, econ.courier_cost, econ.profit], [2050, 800, 70, 1180]);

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
