// The books: accounts, the cash book (a timeline of every taka in and out), partners, fixed assets, marketing spend,
// opening balances, and the dashboard (cash, courier money, stock, net worth, profit). Courier payouts and payroll
// have their own files. Registers (assets, marketing, payouts) write their mirrored cash-book row in the same
// transaction, so the two can never disagree.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { badRequest, notFound } from '../../lib/errors.ts';
import { newId } from '../../lib/ids.ts';
import { addDays, dayRange, shopDay } from '../../lib/time.ts';
import { actorOf, parse, qInt, requireStaff } from '../../http.ts';
import { profitReport } from '../insights/report.ts';
import { accountBalances, advanceBalance, booksStart, capitalTotals, courierBalances, mirror, netWorth, openingTotal, r2, resolveAccount, supplierAdvances } from './books.ts';
import { registerCourierBooks } from './couriers.ts';
import { CATEGORY_META, LEDGER_CATEGORIES, MANUAL_CATEGORIES, type LedgerCategory } from './categories.ts';
import { registerPayroll } from './payroll.ts';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const Entry = z.object({
  entry_date: day, category: z.enum(MANUAL_CATEGORIES as unknown as [LedgerCategory, ...LedgerCategory[]]), amount: z.number().positive().max(1e10),
  description: z.string().max(500).nullable().optional(), reference: z.string().max(200).nullable().optional(), partner_id: z.string().nullable().optional(),
  // Omitted: the default account. null: no account (only for an advance paid before the books started).
  account_id: z.string().nullable().optional(), supplier_id: z.string().nullable().optional(), employee_id: z.string().nullable().optional(), period: month.nullable().optional(),
});
const Asset = z.object({
  name: z.string().trim().min(1).max(200), category: z.string().max(60).default('equipment'), purchase_date: day, cost: z.number().min(0).max(1e10),
  quantity: z.number().int().min(1).default(1), supplier: z.string().max(200).nullable().optional(), notes: z.string().max(1000).nullable().optional(),
  is_disposed: z.boolean().default(false), disposed_at: day.nullable().optional(),
  // Owned when the books started: counts toward net worth, moves no cash.
  is_opening: z.boolean().default(false), account_id: z.string().nullable().optional(),
});
const Spend = z.object({
  spend_date: day, platform: z.enum(['facebook', 'instagram', 'google', 'tiktok', 'youtube', 'influencer', 'print', 'other']).default('facebook'),
  campaign: z.string().max(200).nullable().optional(), amount: z.number().positive().max(1e10), messages: z.number().int().min(0).nullable().optional(), notes: z.string().max(1000).nullable().optional(),
  account_id: z.string().nullable().optional(),
});
const monthStart = (d: string) => `${d.slice(0, 8)}01`;

export function registerAccountingRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const R = { preHandler: requireStaff('accounting:read') };
  const W = { preHandler: requireStaff('accounting:write') };
  const D = { preHandler: requireStaff('accounting:delete') };
  const M = { preHandler: requireStaff('accounting:manage') };
  const pid = (req: { params: unknown }) => (req.params as { id: string }).id;

  app.get('/admin/accounting/categories', R, async () => ({
    categories: LEDGER_CATEGORIES.map((k) => ({ key: k, ...CATEGORY_META[k], manual: (MANUAL_CATEGORIES as readonly string[]).includes(k) })),
  }));

  // ----- accounts: where the money is -----
  app.get('/admin/accounting/accounts', R, async () => ({ accounts: await accountBalances(db) }));
  const Account = z.object({ name: z.string().trim().min(1).max(60), kind: z.enum(['cash', 'bank', 'mobile']).default('cash'), is_active: z.boolean().default(true), is_default: z.boolean().default(false) });
  app.post('/admin/accounting/accounts', M, async (req) => {
    const b = parse(Account, req.body);
    const id = newId('account');
    await db.tx(async (tx) => {
      if (b.is_default) await tx.query('UPDATE accounts SET is_default = false WHERE is_default');
      await tx.query('INSERT INTO accounts (id, name, kind, is_active, is_default) VALUES ($1, $2, $3, $4, $5)', [id, b.name, b.kind, b.is_active, b.is_default]);
    });
    return { id };
  });
  app.post('/admin/accounting/accounts/:id', M, async (req) => {
    const b = parse(Account, req.body);
    await db.tx(async (tx) => {
      const cur = (await tx.query<{ is_default: boolean }>('SELECT is_default FROM accounts WHERE id = $1 FOR UPDATE', [pid(req)])).rows[0];
      if (!cur) throw notFound('No such account');
      if (b.is_default) await tx.query('UPDATE accounts SET is_default = false WHERE is_default AND id <> $1', [pid(req)]);
      // One account is always the default, and it must be in use.
      const isDefault = b.is_default || cur.is_default;
      if (isDefault && !b.is_active) throw badRequest('default_account', 'Choose another default account before switching this one off');
      await tx.query('UPDATE accounts SET name = $2, kind = $3, is_active = $4, is_default = $5 WHERE id = $1', [pid(req), b.name, b.kind, b.is_active, isDefault]);
    });
    return { ok: true };
  });

  // ----- cash book: the timeline -----
  app.get('/admin/accounting/ledger', R, async (req) => {
    const q = parse(z.object({ from: day.optional(), to: day.optional(), category: z.string().optional(), partner_id: z.string().optional(), account_id: z.string().optional(),
      employee_id: z.string().optional(), supplier_id: z.string().optional(), period: month.optional(), limit: qInt(100, 1, 500), offset: qInt(0, 0, 1e6) }), req.query);
    const vals: unknown[] = [];
    const p = (v: unknown) => { vals.push(v); return `$${vals.length}`; };
    const where = ['TRUE'];
    if (q.account_id) where.push(`e.account_id = ${p(q.account_id)}`);
    if (q.from) where.push(`e.entry_date >= ${p(q.from)}`);
    if (q.to) where.push(`e.entry_date <= ${p(q.to)}`);
    const filtered = !!(q.category || q.partner_id || q.employee_id || q.supplier_id || q.period);
    if (q.category) where.push(`e.category = ANY(${p(q.category.split(',').map((c) => c.trim()).filter(Boolean))})`);
    if (q.period) where.push(`e.period = ${p(q.period)}`);
    if (q.partner_id) where.push(`e.partner_id = ${p(q.partner_id)}`);
    if (q.employee_id) where.push(`e.employee_id = ${p(q.employee_id)}`);
    if (q.supplier_id) where.push(`e.supplier_id = ${p(q.supplier_id)}`);
    const rows = (await db.query<{ id: string; direction: 'in' | 'out'; amount: number; category: string; account_id: string | null; running?: number | null }>(`SELECT e.id, e.entry_date::text AS entry_date, e.direction, e.category, e.amount, e.description, e.reference,
        e.source_type, e.period, e.transfer_group, e.account_id, e.partner_id, e.supplier_id, e.employee_id, a.name AS account_name, pt.name AS partner_name, em.name AS employee_name, su.name AS supplier_name
      FROM ledger_entries e LEFT JOIN accounts a ON a.id = e.account_id LEFT JOIN partners pt ON pt.id = e.partner_id
      LEFT JOIN employees em ON em.id = e.employee_id LEFT JOIN suppliers su ON su.id = e.supplier_id
      WHERE ${where.join(' AND ')} ORDER BY e.entry_date, e.created_at, e.id LIMIT 5000`, vals)).rows;
    // A running balance of the account (or of all accounts), when no filter hides rows from the sum.
    let opening: number | null = null, closing: number | null = null;
    if (!filtered) {
      const ov: unknown[] = [];
      const cond = ['account_id IS NOT NULL'];
      if (q.account_id) { ov.push(q.account_id); cond.push(`account_id = $${ov.length}`); }
      opening = 0;
      if (q.from) {
        ov.push(q.from); cond.push(`entry_date < $${ov.length}`);
        opening = r2((await db.query<{ v: number }>(`SELECT COALESCE(sum(CASE WHEN direction = 'in' THEN amount ELSE -amount END), 0) AS v FROM ledger_entries WHERE ${cond.join(' AND ')}`, ov)).rows[0].v);
      }
      let bal = opening;
      for (const r of rows) {
        if (!r.account_id) { r.running = null; continue; } // an advance paid before the books started moved no account
        bal = r2(bal + (r.direction === 'in' ? 1 : -1) * Number(r.amount));
        r.running = bal;
      }
      closing = bal;
    }
    // Money in and out of the business: transfers between accounts and opening balances are neither, and an advance
    // paid before the books started moved no account.
    const real = rows.filter((r) => r.category !== 'transfer' && r.category !== 'opening_balance' && r.account_id);
    const cashIn = r2(real.filter((r) => r.direction === 'in').reduce((s, r) => s + Number(r.amount), 0));
    const cashOut = r2(real.filter((r) => r.direction === 'out').reduce((s, r) => s + Number(r.amount), 0));
    const newest = rows.slice().reverse();
    return { entries: newest.slice(q.offset, q.offset + q.limit), count: rows.length, cash_in: cashIn, cash_out: cashOut, opening_balance: opening, closing_balance: closing };
  });

  const writeEntry = async (id: string | null, b: z.infer<typeof Entry>, actor: string | null) => db.tx(async (tx) => {
    const meta = CATEGORY_META[b.category];
    if (meta.needs_partner && !b.partner_id) throw badRequest('partner_required', 'Choose the partner');
    if (b.partner_id && !(await tx.query('SELECT 1 FROM partners WHERE id = $1', [b.partner_id])).rows[0]) throw badRequest('unknown_partner');
    if (meta.needs_supplier && !b.supplier_id) throw badRequest('supplier_required', 'Choose the supplier');
    if (b.supplier_id && !(await tx.query('SELECT 1 FROM suppliers WHERE id = $1', [b.supplier_id])).rows[0]) throw badRequest('unknown_supplier');
    if (b.employee_id && !(await tx.query('SELECT 1 FROM employees WHERE id = $1', [b.employee_id])).rows[0]) throw badRequest('unknown_employee');
    const account = meta.account_optional && b.account_id === null ? null : await resolveAccount(tx, b.account_id);
    const vals = [b.entry_date, meta.direction, b.category, b.amount, b.description ?? null, b.reference ?? null, meta.needs_partner ? b.partner_id : null, account,
      meta.needs_supplier ? b.supplier_id : null, b.category === 'salary' ? b.employee_id ?? null : null, b.category === 'salary' ? b.period ?? b.entry_date.slice(0, 7) : null];
    if (id) {
      const r = await tx.query(`UPDATE ledger_entries SET entry_date = $2, direction = $3, category = $4, amount = $5, description = $6, reference = $7, partner_id = $8, account_id = $9,
        supplier_id = $10, employee_id = $11, period = $12, updated_at = now() WHERE id = $1 AND source_type = 'manual' AND category = ANY($13)`, [id, ...vals, MANUAL_CATEGORIES]);
      if (!r.rowCount) throw notFound('No such entry (rows from restocks, assets, marketing, payouts and transfers are changed where they were made)');
      return id;
    }
    const nid = newId('ledger');
    await tx.query(`INSERT INTO ledger_entries (id, entry_date, direction, category, amount, description, reference, partner_id, account_id, supplier_id, employee_id, period, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`, [nid, ...vals, actor]);
    return nid;
  });
  app.post('/admin/accounting/ledger', W, async (req) => ({ id: await writeEntry(null, parse(Entry, req.body), actorOf(req).id) }));
  app.post('/admin/accounting/ledger/:id', W, async (req) => ({ id: await writeEntry(pid(req), parse(Entry, req.body), actorOf(req).id) }));
  app.delete('/admin/accounting/ledger/:id', D, async (req) => {
    const row = (await db.query<{ transfer_group: string | null }>(`SELECT transfer_group FROM ledger_entries WHERE id = $1 AND source_type = 'manual'`, [pid(req)])).rows[0];
    if (!row) throw notFound('No such entry (rows from restocks, assets, marketing and payouts are removed where they were made)');
    // Both sides of a transfer go together.
    if (row.transfer_group) await db.query('DELETE FROM ledger_entries WHERE transfer_group = $1', [row.transfer_group]);
    else await db.query('DELETE FROM ledger_entries WHERE id = $1', [pid(req)]);
    return { ok: true };
  });

  // Money moved between our own accounts (bank to cash, bank to bKash): two rows, no income, no cost.
  app.post('/admin/accounting/transfers', W, async (req) => {
    const b = parse(z.object({ from_account_id: z.string(), to_account_id: z.string(), amount: z.number().positive().max(1e10), entry_date: day, note: z.string().max(300).nullable().optional() }), req.body);
    if (b.from_account_id === b.to_account_id) throw badRequest('same_account', 'Choose two different accounts');
    const group = newId('transfer');
    await db.tx(async (tx) => {
      const from = await resolveAccount(tx, b.from_account_id), to = await resolveAccount(tx, b.to_account_id);
      const names = Object.fromEntries((await tx.query<{ id: string; name: string }>('SELECT id, name FROM accounts WHERE id = ANY($1)', [[from, to]])).rows.map((a) => [a.id, a.name]));
      for (const [acct, dir, text] of [[from, 'out', `To ${names[to]}`], [to, 'in', `From ${names[from]}`]] as const) {
        await tx.query(`INSERT INTO ledger_entries (id, entry_date, direction, category, amount, description, account_id, transfer_group, created_by) VALUES ($1, $2, $3, 'transfer', $4, $5, $6, $7, $8)`,
          [newId('ledger'), b.entry_date, dir, b.amount, b.note ? `${text}: ${b.note}` : text, acct, group, actorOf(req).id]);
      }
    });
    return { ok: true };
  });

  // "Count your money": say what an account really holds; any gap is written down as a visible correction.
  app.post('/admin/accounting/reconcile', W, async (req) => {
    const b = parse(z.object({ account_id: z.string(), counted: z.number().min(-1e10).max(1e10), entry_date: day.optional(), note: z.string().max(300).nullable().optional() }), req.body);
    return db.tx(async (tx) => {
      const account = await resolveAccount(tx, b.account_id);
      const bal = (await accountBalances(tx)).find((a) => a.id === account)!.balance;
      const diff = r2(b.counted - bal);
      if (Math.abs(diff) < 0.005) return { difference: 0, books: bal };
      const cat = diff > 0 ? 'adjustment_in' : 'adjustment_out';
      await tx.query(`INSERT INTO ledger_entries (id, entry_date, direction, category, amount, description, account_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [newId('ledger'), b.entry_date ?? shopDay(), CATEGORY_META[cat].direction, cat, Math.abs(diff), b.note || `Counted ৳${b.counted}, books said ৳${bal}`, account, actorOf(req).id]);
      return { difference: diff, books: bal };
    });
  });

  // ----- partners -----
  app.get('/admin/accounting/partners', R, async () => ({
    partners: (await db.query(`SELECT p.id, p.name, p.email, p.phone, p.joined_at::text AS joined_at, p.notes, p.is_active,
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
  app.get('/admin/accounting/assets', R, async () => ({ assets: (await db.query(`SELECT id, name, category, purchase_date::text AS purchase_date, cost, quantity, supplier, notes, is_disposed,
    disposed_at::text AS disposed_at, is_opening FROM fixed_assets ORDER BY is_disposed, purchase_date DESC`)).rows }));
  const saveAsset = async (id: string | null, b: z.infer<typeof Asset>, actor: string | null) => db.tx(async (tx) => {
    const aid = id ?? newId('asset');
    const vals = [b.name, b.category, b.purchase_date, b.cost, b.quantity, b.supplier ?? null, b.notes ?? null, b.is_disposed, b.is_disposed ? b.disposed_at ?? null : null, b.is_opening];
    if (id) {
      const r = await tx.query(`UPDATE fixed_assets SET name = $2, category = $3, purchase_date = $4, cost = $5, quantity = $6, supplier = $7, notes = $8, is_disposed = $9, disposed_at = $10, is_opening = $11 WHERE id = $1`, [id, ...vals]);
      if (!r.rowCount) throw notFound();
    } else {
      await tx.query(`INSERT INTO fixed_assets (id, name, category, purchase_date, cost, quantity, supplier, notes, is_disposed, disposed_at, is_opening) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`, [aid, ...vals]);
    }
    // The purchase was cash out, whether or not the asset was later disposed of. Equipment the business started with moved no cash.
    await mirror(tx, 'fixed_asset', aid, b.is_opening ? null : { date: b.purchase_date, amount: b.cost, description: `Fixed asset: ${b.name}` }, actor, b.account_id);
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
    const rows = (await db.query(`SELECT id, spend_date::text AS spend_date, platform, campaign, amount, messages, notes FROM marketing_spend WHERE spend_date BETWEEN $1 AND $2 ORDER BY spend_date DESC`, [r.fromDay, r.toDay])).rows;
    const byPlatform = (await db.query(`SELECT platform, sum(amount) AS amount, sum(messages)::int AS messages FROM marketing_spend WHERE spend_date BETWEEN $1 AND $2 GROUP BY platform ORDER BY amount DESC`, [r.fromDay, r.toDay])).rows;
    return { spend: rows, by_platform: byPlatform, total: r2(rows.reduce((s, x) => s + Number(x.amount), 0)) };
  });
  const saveSpend = async (id: string | null, b: z.infer<typeof Spend>, actor: string | null) => db.tx(async (tx) => {
    const sid = id ?? newId('marketing');
    const vals = [b.spend_date, b.platform, b.campaign ?? null, b.amount, b.messages ?? null, b.notes ?? null];
    if (id) {
      const r = await tx.query('UPDATE marketing_spend SET spend_date = $2, platform = $3, campaign = $4, amount = $5, messages = $6, notes = $7 WHERE id = $1', [id, ...vals]);
      if (!r.rowCount) throw notFound();
    } else await tx.query('INSERT INTO marketing_spend (id, spend_date, platform, campaign, amount, messages, notes) VALUES ($1, $2, $3, $4, $5, $6, $7)', [sid, ...vals]);
    await mirror(tx, 'marketing', sid, { date: b.spend_date, amount: b.amount, description: `${b.platform}${b.campaign ? `: ${b.campaign}` : ''}` }, actor, b.account_id);
    return sid;
  });
  app.post('/admin/accounting/marketing', W, async (req) => ({ id: await saveSpend(null, parse(Spend, req.body), actorOf(req).id) }));
  app.post('/admin/accounting/marketing/:id', W, async (req) => ({ id: await saveSpend(pid(req), parse(Spend, req.body), actorOf(req).id) }));
  app.delete('/admin/accounting/marketing/:id', D, async (req) => {
    await db.tx(async (tx) => { await tx.query('DELETE FROM marketing_spend WHERE id = $1', [pid(req)]); await mirror(tx, 'marketing', pid(req), null, null); });
    return { ok: true };
  });

  // ----- advances paid to suppliers -----
  app.get('/admin/accounting/supplier-advances', R, async () => {
    const suppliers = await supplierAdvances(db);
    return { suppliers, total: r2(suppliers.reduce((s, x) => s + x.balance, 0)) };
  });
  app.get('/admin/accounting/supplier-advances/:id', R, async (req) => ({ balance: await advanceBalance(db, pid(req)) }));

  // ----- setup: when the books start and what everything held then -----
  app.get('/admin/accounting/setup', R, async () => {
    const accounts = (await db.query<{ id: string; name: string; kind: string; is_active: boolean; opening: number }>(`SELECT a.id, a.name, a.kind, a.is_active,
      COALESCE((SELECT sum(amount) FROM ledger_entries e WHERE e.account_id = a.id AND e.category = 'opening_balance'), 0) AS opening FROM accounts a ORDER BY a.is_active DESC, a.is_default DESC, a.created_at`)).rows;
    const balances = await courierBalances(db);
    const stock = (await db.query<{ v: number }>(`SELECT COALESCE(sum(quantity * landed_unit_cost), 0) AS v FROM stock_batches WHERE source = 'opening'`)).rows[0].v;
    const assets = (await db.query<{ v: number }>('SELECT COALESCE(sum(cost), 0) AS v FROM fixed_assets WHERE is_opening AND NOT is_disposed')).rows[0].v;
    return { start_date: await booksStart(db), accounts, couriers: balances.map((c) => ({ courier: c.courier, label: c.label, opening: c.opening })), opening_stock: r2(stock), opening_assets: r2(assets) };
  });
  app.post('/admin/accounting/setup', M, async (req) => {
    const b = parse(z.object({ start_date: day, accounts: z.array(z.object({ account_id: z.string(), amount: z.number().min(0).max(1e10) })).max(50).default([]),
      couriers: z.array(z.object({ courier: z.string().regex(/^[a-z0-9_-]{2,30}$/), amount: z.number().min(-1e10).max(1e10) })).max(20).default([]) }), req.body);
    await db.tx(async (tx) => {
      await tx.query('UPDATE books_config SET start_date = $1 WHERE id = 1', [b.start_date]);
      for (const a of b.accounts) {
        const account = await resolveAccount(tx, a.account_id);
        await tx.query(`DELETE FROM ledger_entries WHERE category = 'opening_balance' AND account_id = $1`, [account]);
        if (a.amount > 0) await tx.query(`INSERT INTO ledger_entries (id, entry_date, direction, category, amount, description, account_id, created_by) VALUES ($1, $2, 'in', 'opening_balance', $3, 'Opening balance', $4, $5)`,
          [newId('ledger'), b.start_date, a.amount, account, actorOf(req).id]);
      }
      for (const c of b.couriers) {
        if (c.amount === 0) await tx.query('DELETE FROM courier_opening WHERE courier = $1', [c.courier]);
        else await tx.query('INSERT INTO courier_opening (courier, amount) VALUES ($1, $2) ON CONFLICT (courier) DO UPDATE SET amount = EXCLUDED.amount', [c.courier, c.amount]);
      }
    });
    return { ok: true };
  });

  // ----- dashboard: where the money is, what the business is worth, and what it earned -----
  app.get('/admin/accounting/dashboard', R, async (req) => {
    const q = parse(z.object({ from: day.optional(), to: day.optional() }), req.query);
    const today = shopDay();
    const range = dayRange(q.from ?? monthStart(today), q.to ?? today);
    const worth = await netWorth(db);
    const capital = await capitalTotals(db);
    const opening = await openingTotal(db);
    const start = await booksStart(db);
    // Books check: what the business has grown by (net worth, less what it started with and what partners added) should
    // match what the profit report says it earned since the books started. A gap means money not yet recorded.
    const earned = r2(worth.total - opening - capital.net);
    const sinceStart = start ? (await profitReport(ctx, db, dayRange(start, today))).net_profit : null;
    const period = (await db.query<{ cash_in: number; cash_out: number }>(`SELECT COALESCE(sum(amount) FILTER (WHERE direction = 'in'), 0) AS cash_in, COALESCE(sum(amount) FILTER (WHERE direction = 'out'), 0) AS cash_out
      FROM ledger_entries WHERE entry_date BETWEEN $1 AND $2 AND category NOT IN ('transfer', 'opening_balance')`, [range.fromDay, range.toDay])).rows[0];
    const byCategory = (await db.query(`SELECT category, direction, sum(amount) AS amount FROM ledger_entries WHERE entry_date BETWEEN $1 AND $2 AND category <> 'transfer' GROUP BY category, direction ORDER BY amount DESC`,
      [range.fromDay, range.toDay])).rows;
    return {
      start_date: start,
      accounts: worth.accounts, cash_on_hand: worth.cash, courier_balance: worth.courier, couriers: worth.couriers, supplier_advances: worth.advance,
      stock_value: worth.stock, fixed_assets: worth.assets, net_worth: worth.total,
      capital, opening_total: opening,
      check: { earned_by_net_worth: earned, profit_since_start: sinceStart, difference: sinceStart === null ? null : r2(earned - sinceStart) },
      period: { from: range.fromDay, to: range.toDay, cash_in: r2(period.cash_in), cash_out: r2(period.cash_out), by_category: byCategory, profit: await profitReport(ctx, db, range) },
    };
  });

  // Month by month: what came in, what went out, and what was earned.
  app.get('/admin/accounting/monthly', R, async (req) => {
    const q = parse(z.object({ months: qInt(6, 1, 24) }), req.query);
    const today = shopDay();
    const out = [];
    for (let i = 0; i < q.months; i++) {
      const d = new Date(`${monthStart(today)}T00:00:00Z`);
      d.setUTCMonth(d.getUTCMonth() - i);
      const from = d.toISOString().slice(0, 10);
      const next = new Date(d); next.setUTCMonth(next.getUTCMonth() + 1);
      const to = i === 0 ? today : addDays(next.toISOString().slice(0, 10), -1);
      const range = dayRange(from, to);
      const profit = await profitReport(ctx, db, range);
      const cash = (await db.query<{ cash_in: number; cash_out: number }>(`SELECT COALESCE(sum(amount) FILTER (WHERE direction = 'in'), 0) AS cash_in, COALESCE(sum(amount) FILTER (WHERE direction = 'out'), 0) AS cash_out
        FROM ledger_entries WHERE entry_date BETWEEN $1 AND $2 AND category NOT IN ('transfer', 'opening_balance')`, [from, to])).rows[0];
      out.push({ month: from.slice(0, 7), orders: profit.orders, revenue: profit.revenue, gross_profit: profit.gross_profit, expenses: profit.operating_expenses, net_profit: profit.net_profit, cash_in: r2(cash.cash_in), cash_out: r2(cash.cash_out) });
    }
    return { months: out };
  });

  registerCourierBooks(app, ctx);
  registerPayroll(app, ctx);
}
