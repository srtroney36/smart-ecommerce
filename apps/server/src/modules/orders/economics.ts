// What an order really made. "40% margin" means nothing if every parcel loses money on delivery, so each order's
// profit counts everything it cost:
//   revenue      what the customer paid and kept paying (total − refunds; nothing for money never collected)
//   cost of goods FIFO cost of the units that left and stayed out (ready stock), or the production cost (made to order)
//   delivery     what couriers charged us for every parcel that moved (a refused parcel still costs its trip)
//   returns      what bringing goods back cost us, less what the customer paid toward it
//   packaging    the per-parcel packaging cost from Settings → Orders
// Revenue is recognised on what actually happened: a delivered parcel's money, an advance kept on a refusal.
import type { Ctx } from '../../context.ts';
import type { Tx } from '../../db/pool.ts';
import { costVariants } from '../inventory/costing.ts';

type Q = Pick<Tx, 'query'>;
const r2 = (n: number) => Math.round(n * 100) / 100;

export type OrderEconomics = {
  order_id: string; revenue: number; delivery_charged: number; cost_of_goods: number; courier_cost: number; return_cost: number;
  packaging_cost: number; profit: number; margin: number | null; delivery_margin: number;
  // Some units were costed at the variant's cost price because no stock batch covered them.
  fallback_costed: boolean;
};

export async function economicsFor(ctx: Ctx, tx: Q, orderIds: string[]): Promise<Map<string, OrderEconomics>> {
  const out = new Map<string, OrderEconomics>();
  if (!orderIds.length) return out;
  const orders = (await tx.query<{ id: string; status: string; order_type: string; total: number; shipping_total: number; paid_total: number; refunded_total: number;
    production_cost: number; production_freight: number; fulfillment_status: string }>(
    `SELECT id, status, order_type, total, shipping_total, paid_total, refunded_total, production_cost, production_freight, fulfillment_status FROM orders WHERE id = ANY($1)`, [orderIds])).rows;
  const items = (await tx.query<{ id: string; order_id: string; variant_id: string | null }>('SELECT id, order_id, variant_id FROM order_items WHERE order_id = ANY($1)', [orderIds])).rows;
  const parcels = (await tx.query<{ order_id: string; courier_fee: number; status: string }>(
    `SELECT order_id, courier_fee, status FROM fulfillments WHERE order_id = ANY($1) AND status <> 'cancelled'`, [orderIds])).rows;
  const returns = (await tx.query<{ order_id: string; c: number; p: number }>(
    `SELECT order_id, sum(return_shipping_cost) AS c, sum(customer_paid) AS p FROM order_returns WHERE order_id = ANY($1) AND status <> 'cancelled' GROUP BY order_id`, [orderIds])).rows;
  const costing = await costVariants(tx, items.filter((i) => i.variant_id).map((i) => i.variant_id!));
  const packaging = (await ctx.settings.get('orders')).packaging_cost_per_order;

  for (const o of orders) {
    const moved = parcels.filter((p) => p.order_id === o.id && p.status !== 'packed');
    const courier = moved.reduce((s, p) => s + Number(p.courier_fee), 0);
    let cogs = 0;
    let fallbackCosted = false;
    // Shelf items cost their FIFO layers; made pieces their production cost (a mixed order has both).
    if (o.order_type === 'ready_stock' || o.order_type === 'mixed') {
      for (const it of items.filter((i) => i.order_id === o.id && i.variant_id)) {
        const c = costing.get(it.variant_id!);
        cogs += c?.item_costs.get(it.id) ?? 0;
        if (c && c.uncosted_units > 0) fallbackCosted = true;
      }
    }
    if (o.order_type !== 'ready_stock' && (o.status !== 'cancelled' || moved.length)) {
      cogs += Number(o.production_cost) + Number(o.production_freight);
    }
    const ret = returns.find((r) => r.order_id === o.id);
    const returnCost = ret ? Math.max(0, Number(ret.c) - Number(ret.p)) : 0;
    const revenue = r2(Number(o.paid_total) - Number(o.refunded_total));
    // Delivery charged counts only when the customer actually paid for it (a delivered order).
    const deliveryCharged = o.fulfillment_status === 'delivered' || o.status === 'completed' ? Number(o.shipping_total) : 0;
    const pack = moved.length * packaging;
    const profit = r2(revenue - cogs - courier - returnCost - pack);
    out.set(o.id, {
      order_id: o.id, revenue, delivery_charged: deliveryCharged, cost_of_goods: r2(cogs), courier_cost: r2(courier), return_cost: r2(returnCost),
      packaging_cost: r2(pack), profit, margin: revenue > 0 ? Math.round((profit / revenue) * 1000) / 10 : null,
      delivery_margin: r2(deliveryCharged - courier), fallback_costed: fallbackCosted,
    });
  }
  return out;
}
