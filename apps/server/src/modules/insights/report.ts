// The numbers: one profit report (used by Insights and the Accounting dashboard) built from each order's real
// economics, plus sales breakdowns. Replaces both "Sales Insights" and the separate analytics plugin of the old
// system: one place, one definition of every figure.
import type { Ctx } from '../../context.ts';
import type { Tx } from '../../db/pool.ts';
import { shopDay } from '../../lib/time.ts';
import { economicsFor } from '../orders/economics.ts';

type Q = Pick<Tx, 'query'>;
type Range = { from: Date; to: Date; fromDay: string; toDay: string };
const r2 = (n: number) => Math.round(n * 100) / 100;

// Orders placed in the range that are real (not drafts, not deleted).
async function ordersIn(db: Q, range: Range) {
  return (await db.query<{ id: string; status: string; total: number; source: string; created_via: string; placed_at: Date; fulfillment_status: string; order_type: string }>(
    `SELECT id, status, total, source, created_via, placed_at, fulfillment_status, order_type FROM orders
     WHERE deleted_at IS NULL AND status <> 'draft' AND placed_at >= $1 AND placed_at < $2`, [range.from, range.to])).rows;
}

export async function profitReport(ctx: Ctx, db: Q, range: Range) {
  const orders = await ordersIn(db, range);
  const econ = await economicsFor(ctx, db, orders.map((o) => o.id));
  let revenue = 0, cogs = 0, courier = 0, returns = 0, packaging = 0, delivery = 0;
  for (const e of econ.values()) {
    revenue += e.revenue; cogs += e.cost_of_goods; courier += e.courier_cost; returns += e.return_cost; packaging += e.packaging_cost; delivery += e.delivery_charged;
  }
  const gross = revenue - cogs - courier - returns - packaging;
  // Expenses from the cash book in the same days (marketing, salaries, rent ...), and write-offs at cost.
  const expenses = (await db.query<{ category: string; amount: number }>(`SELECT category, sum(amount) AS amount FROM ledger_entries
    WHERE entry_date BETWEEN $1 AND $2 AND category IN ('marketing', 'packaging', 'salary', 'contractor', 'rent_utilities', 'other_expense') GROUP BY category`, [range.fromDay, range.toDay])).rows;
  const otherIncome = (await db.query<{ v: number }>(`SELECT COALESCE(sum(amount), 0) AS v FROM ledger_entries WHERE entry_date BETWEEN $1 AND $2 AND category = 'other_income'`, [range.fromDay, range.toDay])).rows[0].v;
  const opex = expenses.reduce((s, e) => s + Number(e.amount), 0);
  return {
    orders: orders.length,
    revenue: r2(revenue), cost_of_goods: r2(cogs), courier_cost: r2(courier), return_cost: r2(returns), packaging_cost: r2(packaging),
    delivery_charged: r2(delivery), delivery_margin: r2(delivery - courier),
    gross_profit: r2(gross), gross_margin: revenue > 0 ? Math.round((gross / revenue) * 1000) / 10 : null,
    expenses: expenses.map((e) => ({ category: e.category, amount: Number(e.amount) })), operating_expenses: r2(opex), other_income: Number(otherIncome),
    net_profit: r2(gross - opex + Number(otherIncome)),
  };
}

export async function salesReport(ctx: Ctx, db: Q, range: Range) {
  const orders = await ordersIn(db, range);
  const econ = await economicsFor(ctx, db, orders.map((o) => o.id));
  const byDay = new Map<string, { day: string; orders: number; revenue: number; profit: number }>();
  for (let d = new Date(range.from); d < range.to; d = new Date(d.getTime() + 86400_000)) byDay.set(shopDay(d), { day: shopDay(d), orders: 0, revenue: 0, profit: 0 });
  const bySource = new Map<string, { source: string; orders: number; revenue: number }>();
  let cancelled = 0, delivered = 0, returned = 0, aiOrders = 0;
  for (const o of orders) {
    const e = econ.get(o.id)!;
    const d = byDay.get(shopDay(new Date(o.placed_at)));
    if (d) { d.orders++; d.revenue += e.revenue; d.profit += e.profit; }
    const s = bySource.get(o.source) ?? { source: o.source, orders: 0, revenue: 0 };
    s.orders++; s.revenue += e.revenue; bySource.set(o.source, s);
    if (o.status === 'cancelled') cancelled++;
    if (o.fulfillment_status === 'delivered' || o.status === 'completed') delivered++;
    if (o.fulfillment_status === 'returned') returned++;
    if (o.created_via === 'ai') aiOrders++;
  }
  const top = (await db.query(`SELECT i.product_id, i.title, max(i.thumbnail) AS thumbnail, sum(i.quantity)::int AS units, sum(i.quantity * i.unit_price) AS sales
    FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.deleted_at IS NULL AND o.status NOT IN ('draft', 'cancelled') AND o.placed_at >= $1 AND o.placed_at < $2
    GROUP BY i.product_id, i.title ORDER BY units DESC LIMIT 10`, [range.from, range.to])).rows;
  const districts = (await db.query(`SELECT shipping_district AS district, count(*)::int AS orders FROM orders WHERE deleted_at IS NULL AND status <> 'draft' AND placed_at >= $1 AND placed_at < $2
    GROUP BY shipping_district ORDER BY orders DESC LIMIT 10`, [range.from, range.to])).rows;
  const settled = delivered + returned;
  const valued = orders.filter((o) => o.status !== 'cancelled');
  return {
    range: { from: range.fromDay, to: range.toDay },
    totals: {
      orders: orders.length, cancelled, delivered, returned, ai_orders: aiOrders,
      average_order_value: valued.length ? r2(valued.reduce((s, o) => s + Number(o.total), 0) / valued.length) : 0,
      delivery_success_rate: settled ? Math.round((delivered / settled) * 100) : null,
    },
    by_day: [...byDay.values()].map((d) => ({ ...d, revenue: r2(d.revenue), profit: r2(d.profit) })),
    by_source: [...bySource.values()].map((s) => ({ ...s, revenue: r2(s.revenue) })).sort((a, b) => b.orders - a.orders),
    top_products: top, top_districts: districts,
    profit: await profitReport(ctx, db, range),
  };
}
