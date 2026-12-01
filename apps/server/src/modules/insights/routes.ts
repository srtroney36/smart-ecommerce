// Reports and the home dashboard ("what needs me right now" plus today's numbers).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { dayRange, shopDay } from '../../lib/time.ts';
import { can, parse, requireStaff } from '../../http.ts';
import { economicsFor } from '../orders/economics.ts';
import { stageCounts } from '../orders/queries.ts';
import { salesReport } from './report.ts';

export function registerInsightsRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional();

  app.get('/admin/insights/sales', { preHandler: requireStaff('insights:read') }, async (req) => {
    const q = parse(z.object({ from: day, to: day }), req.query);
    return salesReport(ctx, db, dayRange(q.from, q.to));
  });

  // Per-order profit for a list (the orders page shows it when the user may see insights).
  app.get('/admin/insights/orders', { preHandler: requireStaff('insights:read') }, async (req) => {
    const q = parse(z.object({ from: day, to: day }), req.query);
    const r = dayRange(q.from, q.to);
    const ids = (await db.query<{ id: string }>(`SELECT id FROM orders WHERE deleted_at IS NULL AND status <> 'draft' AND placed_at >= $1 AND placed_at < $2 ORDER BY placed_at DESC LIMIT 500`, [r.from, r.to])).rows;
    const econ = await economicsFor(ctx, db, ids.map((x) => x.id));
    const meta = (await db.query<{ id: string }>(`SELECT id, display_id, customer_name, status, fulfillment_status, total, placed_at FROM orders WHERE id = ANY($1)`, [ids.map((x) => x.id)])).rows;
    return { orders: meta.map((m) => ({ ...m, ...econ.get(m.id) })) };
  });

  app.get('/admin/dashboard', { preHandler: requireStaff() }, async (req) => {
    const today = dayRange(shopDay(), shopDay());
    const t = (await db.query<{ orders: number; sales: number; ai_orders: number; website: number }>(`SELECT count(*)::int AS orders, COALESCE(sum(total), 0) AS sales,
      count(*) FILTER (WHERE created_via = 'ai')::int AS ai_orders, count(*) FILTER (WHERE source = 'website')::int AS website
      FROM orders WHERE deleted_at IS NULL AND status NOT IN ('draft', 'cancelled') AND placed_at >= $1 AND placed_at < $2`, [today.from, today.to])).rows[0];
    const inbox = (await db.query<{ open: number; needs_human: number; unread: number; drafts: number }>(`SELECT
      count(*) FILTER (WHERE status = 'open')::int AS open, count(*) FILTER (WHERE needs_human AND status = 'open')::int AS needs_human,
      COALESCE(sum(unread_count), 0)::int AS unread,
      (SELECT count(*)::int FROM ai_drafts WHERE status IN ('ready', 'failed')) AS drafts FROM conversations WHERE channel <> 'simulator'`)).rows[0];
    const low = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM variants v JOIN products p ON p.id = v.product_id WHERE v.manage_inventory AND v.deleted_at IS NULL
      AND p.deleted_at IS NULL AND p.status = 'published' AND NOT p.is_made_to_order AND v.stock_on_hand - v.stock_reserved <= v.low_stock_threshold`)).rows[0].n;
    // Money beyond today's sales (profit, the 30-day trend) only for those who may see reports.
    const month = can(req, 'insights:read') ? await salesReport(ctx, db, dayRange(undefined, undefined)) : null;
    return {
      today: t, processing: await stageCounts(db), inbox, low_stock: low,
      last_30_days: month && { by_day: month.by_day, totals: month.totals,
        profit: { revenue: month.profit.revenue, gross_profit: month.profit.gross_profit, net_profit: month.profit.net_profit } },
    };
  });
}
