// The books: cash book, partners, fixed assets, marketing spend, and the dashboard (cash, profit, net worth).
// Registers (fixed assets, marketing) write their mirrored cash-book row in the same transaction, so the two can
// never disagree.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import type { Tx } from '../../db/pool.ts';
import { badRequest, notFound } from '../../lib/errors.ts';
import { newId } from '../../lib/ids.ts';
import { dayRange } from '../../lib/time.ts';
import { actorOf, parse, qInt, requireStaff } from '../../http.ts';
import { costVariants } from '../inventory/costing.ts';
import { profitReport } from '../insights/report.ts';
import { CATEGORY_META, LEDGER_CATEGORIES, MANUAL_CATEGORIES, type LedgerCategory } from './categories.ts';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Entry = z.object({
  entry_date: day, category: z.enum(MANUAL_CATEGORIES as unknown as [LedgerCategory, ...LedgerCategory[]]), amount: z.number().positive().max(1e10),
  description: z.string().max(500).nullable().optional(), reference: z.string().max(200).nullable().optional(), partner_id: z.string().nullable().optional(),
});
const Asset = z.object({
  name: z.string().trim().min(1).max(200), category: z.string().max(60).default('equipment'), purchase_date: day, cost: z.number().min(0).max(1e10),
  quantity: z.number().int().min(1).default(1), supplier: z.string().max(200).nullable().optional(), notes: z.string().max(1000).nullable().optional(),
  is_disposed: z.boolean().default(false), disposed_at: day.nullable().optional(),
});
const Spend = z.object({
  spend_date: day, platform: z.enum(['facebook', 'instagram', 'google', 'tiktok', 'youtube', 'influencer', 'print', 'other']).default('facebook'),
  campaign: z.string().max(200).nullable().optional(), amount: z.number().positive().max(1e10), messages: z.number().int().min(0).nullable().optional(), notes: z.string().max(1000).nullable().optional(),
});

async function mirror(tx: Tx, source: 'fixed_asset' | 'marketing', sourceId: string, row: { date: string; amount: number; description: string } | null, actor: string | null) {
  if (!row || row.amount <= 0) { await tx.query('DELETE FROM ledger_entries WHERE source_type = $1 AND source_id = $2', [source, sourceId]); return; }
  await tx.query(`INSERT INTO ledger_entries (id, entry_date, direction, category, amount, description, source_type, source_id, created_by) VALUES ($1, $2, 'out', $3, $4, $5, $3, $6, $7)
    ON CONFLICT (source_type, source_id) WHERE source_id IS NOT NULL DO UPDATE SET entry_date = EXCLUDED.entry_date, amount = EXCLUDED.amount, description = EXCLUDED.description, updated_at = now()`,
  [newId('ledger'), row.date, source, row.amount, row.description, sourceId, actor]);
}

export function registerAccountingRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const R = { preHandler: requireStaff('accounting:read') };
  const W = { preHandler: requireStaff('accounting:write') };
  const D = { preHandler: requireStaff('accounting:delete') };
  const pid = (req: { params: unknown }) => (req.params as { id: string }).id;

  app.get('/admin/accounting/categories', R, async () => ({
    categories: LEDGER_CATEGORIES.map((k) => ({ key: k, ...CATEGORY_META[k], manual: (MANUAL_CATEGORIES as readonly string[]).includes(k) })),
  }));

  // ----- cash book -----
  app.get('/admin/accounting/ledger', R, async (req) => {
    const q = parse(z.object({ from: day.optional(), to: day.optional(), category: z.string().optional(), partner_id: z.string().optional(), limit: qInt(100, 1, 500), offset: qInt(0, 0, 1e6) }), req.query);
    const where = ['TRUE'];
    const vals: unknown[] = [];
    const p = (v: unknown) => { vals.push(v); return `$${vals.length}`; };
    if (q.from) where.push(`e.entry_date >= ${p(q.from)}`);
    if (q.to) where.push(`e.entry_date <= ${p(q.to)}`);
    if (q.category) where.push(`e.category = ${p(q.category)}`);
    if (q.partner_id) where.push(`e.partner_id = ${p(q.partner_id)}`);
    const w = where.join(' AND ');
    const rows = (await db.query(`SELECT e.*, pt.name AS partner_name FROM ledger_entries e LEFT JOIN partners pt ON pt.id = e.partner_id WHERE ${w}
      ORDER BY e.entry_date DESC, e.created_at DESC LIMIT ${q.limit} OFFSET ${q.offset}`, vals)).rows;
    const totals = (await db.query<{ cash_in: number; cash_out: number; n: number }>(`SELECT COALESCE(sum(amount) FILTER (WHERE direction = 'in'), 0) AS cash_in,
      COALESCE(sum(amount) FILTER (WHERE direction = 'out'), 0) AS cash_out, count(*)::int AS n FROM ledger_entries e WHERE ${w}`, vals)).rows[0];
    return { entries: rows, count: totals.n, cash_in: totals.cash_in, cash_out: totals.cash_out };
  });

  const writeEntry = async (id: string | null, b: z.infer<typeof Entry>, actor: string | null) => {
    const meta = CATEGORY_META[b.category];
    if (meta.needs_partner && !b.partner_id) throw badRequest('partner_required', 'Choose the partner');
    if (b.partner_id && !(await db.query('SELECT 1 FROM partners WHERE id = $1', [b.partner_id])).rows[0]) throw badRequest('unknown_partner');
    const vals = [b.entry_date, meta.direction, b.category, b.amount, b.description ?? null, b.reference ?? null, meta.needs_partner ? b.partner_id : null];
    if (id) {
      const r = await db.query(`UPDATE ledger_entries SET entry_date = $2, direction = $3, category = $4, amount = $5, description = $6, reference = $7, partner_id = $8, updated_at = now()
        WHERE id = $1 AND source_type = 'manual'`, [id, ...vals]);
      if (!r.rowCount) throw notFound('No such entry (rows from restocks, assets and marketing are edited there)');
      return id;
    }
    const nid = newId('ledger');
    await db.query(`INSERT INTO ledger_entries (id, entry_date, direction, category, amount, description, reference, partner_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [nid, ...vals, actor]);
    return nid;
  };
  app.post('/admin/accounting/ledger', W, async (req) => ({ id: await writeEntry(null, parse(Entry, req.body), actorOf(req).id) }));
  app.post('/admin/accounting/ledger/:id', W, async (req) => ({ id: await writeEntry(pid(req), parse(Entry, req.body), actorOf(req).id) }));
  app.delete('/admin/accounting/ledger/:id', D, async (req) => {
    const r = await db.query(`DELETE FROM ledger_entries WHERE id = $1 AND source_type = 'manual'`, [pid(req)]);
    if (!r.rowCount) throw notFound('No such entry (rows from restocks, assets and marketing are removed there)');
    return { ok: true };
  });

  // ----- partners -----
  app.get('/admin/accounting/partners', R, async () => ({
    partners: (await db.query(`SELECT p.*,
      COALESCE((SELECT sum(amount) FROM ledger_entries e WHERE e.partner_id = p.id AND e.category = 'capital_contribution'), 0) AS invested,
      COALESCE((SELECT sum(amount) FROM ledger_entries e WHERE e.partner_id = p.id AND e.category = 'partner_drawing'), 0) AS drawn
      FROM partners p ORDER BY p.is_active DESC, p.name`)).rows.map((p) => ({ ...p, net: Number(p.invested) - Number(p.drawn) })),
  }));
  const Partner = z.object({ name: z.string().trim().min(1).max(120), email: z.string().email().nullable().optional(), phone: z.string().max(40).nullable().optional(),
    joined_at: day.nullable().optional(), notes: z.string().max(1000).nullable().optional(), is_active: z.boolean().default(true) });
  app.post('/admin/accounting/partners', W, async (req) => {
    const b = parse(Partner, req.body);
    const id = newId('partner');
    await db.query('INSERT INTO partners (id, name, email, phone, joined_at, notes, is_active) VALUES ($1, $2, $3, $4, $5, $6, $7)', [id, b.name, b.email ?? null, b.phone ?? null, b.joined_at ?? null, b.notes ?? null, b.is_active]);
    return { id };
  });
  app.post('/admin/accounting/partners/:id', W, async (req) => {
    const b = parse(Partner, req.body);
    await db.query('UPDATE partners SET name = $2, email = $3, phone = $4, joined_at = $5, notes = $6, is_active = $7 WHERE id = $1', [pid(req), b.name, b.email ?? null, b.phone ?? null, b.joined_at ?? null, b.notes ?? null, b.is_active]);
    return { ok: true };
  });

  // ----- fixed assets -----
  app.get('/admin/accounting/assets', R, async () => ({ assets: (await db.query('SELECT * FROM fixed_assets ORDER BY is_disposed, purchase_date DESC')).rows }));
  const saveAsset = async (id: string | null, b: z.infer<typeof Asset>, actor: string | null) => db.tx(async (tx) => {
    const aid = id ?? newId('asset');
    const vals = [b.name, b.category, b.purchase_date, b.cost, b.quantity, b.supplier ?? null, b.notes ?? null, b.is_disposed, b.is_disposed ? b.disposed_at ?? null : null];
    if (id) {
      const r = await tx.query(`UPDATE fixed_assets SET name = $2, category = $3, purchase_date = $4, cost = $5, quantity = $6, supplier = $7, notes = $8, is_disposed = $9, disposed_at = $10 WHERE id = $1`, [id, ...vals]);
      if (!r.rowCount) throw notFound();
    } else {
      await tx.query(`INSERT INTO fixed_assets (id, name, category, purchase_date, cost, quantity, supplier, notes, is_disposed, disposed_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [aid, ...vals]);
    }
    // The purchase was cash out, whether or not the asset was later disposed of.
    await mirror(tx, 'fixed_asset', aid, { date: b.purchase_date, amount: b.cost, description: `Fixed asset: ${b.name}` }, actor);
    return aid;
  });
  app.post('/admin/accounting/assets', W, async (req) => ({ id: await saveAsset(null, parse(Asset, req.body), actorOf(req).id) }));
  app.post('/admin/accounting/assets/:id', W, async (req) => ({ id: await saveAsset(pid(req), parse(Asset, req.body), actorOf(req).id) }));
  app.delete('/admin/accounting/assets/:id', D, async (req) => {
    await db.tx(async (tx) => { await tx.query('DELETE FROM fixed_assets WHERE id = $1', [pid(req)]); await mirror(tx, 'fixed_asset', pid(req), null, null); });
    return { ok: true };
  });

  // ----- marketing spend -----
  app.get('/admin/accounting/marketing', R, async (req) => {
    const q = parse(z.object({ from: day.optional(), to: day.optional() }), req.query);
    const r = dayRange(q.from, q.to);
    const rows = (await db.query('SELECT * FROM marketing_spend WHERE spend_date BETWEEN $1 AND $2 ORDER BY spend_date DESC', [r.fromDay, r.toDay])).rows;
    const byPlatform = (await db.query(`SELECT platform, sum(amount) AS amount, sum(messages)::int AS messages FROM marketing_spend WHERE spend_date BETWEEN $1 AND $2 GROUP BY platform ORDER BY amount DESC`, [r.fromDay, r.toDay])).rows;
    return { spend: rows, by_platform: byPlatform };
  });
  const saveSpend = async (id: string | null, b: z.infer<typeof Spend>, actor: string | null) => db.tx(async (tx) => {
    const sid = id ?? newId('marketing');
    const vals = [b.spend_date, b.platform, b.campaign ?? null, b.amount, b.messages ?? null, b.notes ?? null];
    if (id) {
      const r = await tx.query('UPDATE marketing_spend SET spend_date = $2, platform = $3, campaign = $4, amount = $5, messages = $6, notes = $7 WHERE id = $1', [id, ...vals]);
      if (!r.rowCount) throw notFound();
    } else await tx.query('INSERT INTO marketing_spend (id, spend_date, platform, campaign, amount, messages, notes) VALUES ($1, $2, $3, $4, $5, $6, $7)', [sid, ...vals]);
    await mirror(tx, 'marketing', sid, { date: b.spend_date, amount: b.amount, description: `${b.platform}${b.campaign ? `: ${b.campaign}` : ''}` }, actor);
    return sid;
  });
  app.post('/admin/accounting/marketing', W, async (req) => ({ id: await saveSpend(null, parse(Spend, req.body), actorOf(req).id) }));
  app.post('/admin/accounting/marketing/:id', W, async (req) => ({ id: await saveSpend(pid(req), parse(Spend, req.body), actorOf(req).id) }));
  app.delete('/admin/accounting/marketing/:id', D, async (req) => {
    await db.tx(async (tx) => { await tx.query('DELETE FROM marketing_spend WHERE id = $1', [pid(req)]); await mirror(tx, 'marketing', pid(req), null, null); });
    return { ok: true };
  });

  // ----- dashboard -----
  // Cash on hand = money customers paid (net of refunds) + ledger in − ledger out − courier fees on parcels that moved.
  // Net worth = cash + stock at FIFO cost + fixed assets still owned.
  app.get('/admin/accounting/dashboard', R, async (req) => {
    const q = parse(z.object({ from: day.optional(), to: day.optional() }), req.query);
    const range = dayRange(q.from, q.to);
    const cash = (await db.query<{ sales_cash: number; ledger_in: number; ledger_out: number; courier: number }>(`SELECT
      (SELECT COALESCE(sum(CASE WHEN t.kind = 'payment' THEN t.amount ELSE -t.amount END), 0) FROM order_transactions t JOIN orders o ON o.id = t.order_id WHERE o.deleted_at IS NULL) AS sales_cash,
      (SELECT COALESCE(sum(amount), 0) FROM ledger_entries WHERE direction = 'in') AS ledger_in,
      (SELECT COALESCE(sum(amount), 0) FROM ledger_entries WHERE direction = 'out') AS ledger_out,
      (SELECT COALESCE(sum(f.courier_fee), 0) FROM fulfillments f JOIN orders o ON o.id = f.order_id WHERE o.deleted_at IS NULL AND f.status NOT IN ('packed', 'cancelled')) AS courier`)).rows[0];
    const cashOnHand = Number(cash.sales_cash) + Number(cash.ledger_in) - Number(cash.ledger_out) - Number(cash.courier);
    const variants = (await db.query<{ id: string }>('SELECT id FROM variants WHERE manage_inventory AND deleted_at IS NULL')).rows.map((r) => r.id);
    const costing = await costVariants(db, variants);
    const stockValue = [...costing.values()].reduce((s, c) => s + c.remaining_value, 0);
    const assets = (await db.query<{ v: number }>('SELECT COALESCE(sum(cost), 0) AS v FROM fixed_assets WHERE NOT is_disposed')).rows[0].v;
    const equity = (await db.query<{ invested: number; drawn: number }>(`SELECT COALESCE(sum(amount) FILTER (WHERE category = 'capital_contribution'), 0) AS invested,
      COALESCE(sum(amount) FILTER (WHERE category = 'partner_drawing'), 0) AS drawn FROM ledger_entries`)).rows[0];
    const byCategory = (await db.query(`SELECT category, direction, sum(amount) AS amount FROM ledger_entries WHERE entry_date BETWEEN $1 AND $2 GROUP BY category, direction ORDER BY amount DESC`,
      [range.fromDay, range.toDay])).rows;
    const profit = await profitReport(ctx, db, range);
    return {
      cash_on_hand: Math.round(cashOnHand * 100) / 100, stock_value: Math.round(stockValue * 100) / 100, fixed_assets: Number(assets),
      net_worth: Math.round((cashOnHand + stockValue + Number(assets)) * 100) / 100,
      capital: { invested: Number(equity.invested), drawn: Number(equity.drawn), net: Number(equity.invested) - Number(equity.drawn) },
      period: { from: range.fromDay, to: range.toDay, by_category: byCategory, profit },
    };
  });
}
