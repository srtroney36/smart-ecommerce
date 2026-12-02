// What the books hold, worked out from the rows (never stored): the balance of each account, what each courier owes us,
// what suppliers hold of our advances, what the stock is worth, and from those the business's net worth.
//
// Accounting reads orders and stock one way and never writes to them. Two things come from orders: profit (the same
// report as Sales Insights) and what each courier owes us (its delivered parcels: COD collected less its fee).
import type { Tx } from '../../db/pool.ts';
import { badRequest } from '../../lib/errors.ts';
import { newId } from '../../lib/ids.ts';
import { shopDayStart } from '../../lib/time.ts';
import { costVariants } from '../inventory/costing.ts';

export type Q = Pick<Tx, 'query'>;
export const r2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export const COURIER_LABELS: Record<string, string> = { steadfast: 'Steadfast', redx: 'RedX', pathao: 'Pathao' };
export const courierLabel = (c: string) => COURIER_LABELS[c] ?? c.replace(/^./, (x) => x.toUpperCase());
// Couriers that always show, even before their first parcel. 'manual' (our own rider, handed over) has no wallet.
const ALWAYS = ['steadfast', 'redx', 'pathao'];

export async function booksStart(db: Q): Promise<string | null> {
  return (await db.query<{ d: string | null }>('SELECT start_date::text AS d FROM books_config WHERE id = 1')).rows[0]?.d ?? null;
}

// ----- accounts -----
export async function defaultAccountId(db: Q): Promise<string> {
  const r = (await db.query<{ id: string }>('SELECT id FROM accounts WHERE is_active ORDER BY is_default DESC, created_at LIMIT 1')).rows[0];
  if (!r) throw badRequest('no_account', 'Add an account (cash, bank, bKash) first');
  return r.id;
}

// The account an entry uses: the one named (it must exist and be in use), or the default.
export async function resolveAccount(db: Q, id: string | null | undefined): Promise<string> {
  if (!id) return defaultAccountId(db);
  const a = (await db.query<{ is_active: boolean }>('SELECT is_active FROM accounts WHERE id = $1', [id])).rows[0];
  if (!a) throw badRequest('unknown_account', 'No such account');
  if (!a.is_active) throw badRequest('inactive_account', 'That account is no longer in use');
  return id;
}

export type AccountRow = { id: string; name: string; kind: string; is_default: boolean; is_active: boolean; balance: number };
export async function accountBalances(db: Q): Promise<AccountRow[]> {
  return (await db.query<AccountRow>(`SELECT a.id, a.name, a.kind, a.is_default, a.is_active,
      COALESCE(sum(CASE WHEN e.direction = 'in' THEN e.amount ELSE -e.amount END), 0) AS balance
    FROM accounts a LEFT JOIN ledger_entries e ON e.account_id = a.id GROUP BY a.id ORDER BY a.is_active DESC, a.is_default DESC, a.created_at`)).rows
    .map((a) => ({ ...a, balance: r2(a.balance) }));
}

// ----- a row mirrored from a register (asset, ad spend, courier payout) -----
// The register and its cash-book row are written in one transaction, so they cannot disagree.
export async function mirror(tx: Tx, source: 'fixed_asset' | 'marketing' | 'courier_payout', sourceId: string,
  row: { date: string; amount: number; description: string; reference?: string | null } | null, actor: string | null, accountId?: string | null) {
  if (!row || row.amount <= 0) { await tx.query('DELETE FROM ledger_entries WHERE source_type = $1 AND source_id = $2', [source, sourceId]); return; }
  const direction = source === 'courier_payout' ? 'in' : 'out';
  const existing = (await tx.query<{ account_id: string | null }>('SELECT account_id FROM ledger_entries WHERE source_type = $1 AND source_id = $2', [source, sourceId])).rows[0];
  const account = accountId ? await resolveAccount(tx, accountId) : existing?.account_id ?? await defaultAccountId(tx);
  await tx.query(`INSERT INTO ledger_entries (id, entry_date, direction, category, amount, description, reference, account_id, source_type, source_id, created_by)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $4, $9, $10)
    ON CONFLICT (source_type, source_id) WHERE source_id IS NOT NULL DO UPDATE SET entry_date = EXCLUDED.entry_date, amount = EXCLUDED.amount,
      description = EXCLUDED.description, reference = EXCLUDED.reference, account_id = EXCLUDED.account_id, updated_at = now()`,
  [newId('ledger'), row.date, direction, source, row.amount, row.description, row.reference ?? null, account, sourceId, actor]);
}

// ----- couriers -----
export type CourierBalance = { courier: string; label: string; opening: number; delivered: number; payouts: number; adjustments: number; balance: number };
// What a courier owes us = opening + its parcels since the books started (delivered: COD collected less its fee; sent
// back: just its fee) - what it has paid out + corrections. Parcels our own rider handed over ('manual') have no wallet.
export async function courierBalances(db: Q): Promise<CourierBalance[]> {
  const start = await booksStart(db);
  const from = start ? shopDayStart(start) : null;
  const parcels = (await db.query<{ courier: string; v: number }>(`SELECT f.courier, sum(CASE WHEN f.status = 'delivered' THEN COALESCE(f.cod_amount, 0) - f.courier_fee ELSE -f.courier_fee END) AS v
    FROM fulfillments f JOIN orders o ON o.id = f.order_id
    WHERE o.deleted_at IS NULL AND f.courier <> 'manual'
      AND ((f.status = 'delivered' AND ($1::timestamptz IS NULL OR f.delivered_at >= $1)) OR (f.status = 'returned' AND ($1::timestamptz IS NULL OR f.returned_at >= $1)))
    GROUP BY f.courier`, [from])).rows;
  const payouts = (await db.query<{ courier: string; v: number }>('SELECT courier, sum(amount) AS v FROM courier_payouts GROUP BY courier')).rows;
  const adjustments = (await db.query<{ courier: string; v: number }>('SELECT courier, sum(amount) AS v FROM courier_adjustments GROUP BY courier')).rows;
  const opening = (await db.query<{ courier: string; v: number }>('SELECT courier, amount AS v FROM courier_opening')).rows;
  const keys = new Set<string>(ALWAYS);
  for (const r of [...parcels, ...payouts, ...adjustments, ...opening]) keys.add(r.courier);
  const pick = (rows: { courier: string; v: number }[], k: string) => Number(rows.find((r) => r.courier === k)?.v ?? 0);
  return [...keys].map((k) => {
    const o = pick(opening, k), d = pick(parcels, k), p = pick(payouts, k), a = pick(adjustments, k);
    return { courier: k, label: courierLabel(k), opening: r2(o), delivered: r2(d), payouts: r2(p), adjustments: r2(a), balance: r2(o + d - p + a) };
  }).sort((x, y) => ALWAYS.indexOf(x.courier) - ALWAYS.indexOf(y.courier) || x.courier.localeCompare(y.courier));
}

// ----- suppliers' advances -----
export type SupplierAdvance = { id: string; name: string; advanced: number; applied: number; balance: number };
export async function supplierAdvances(db: Q): Promise<SupplierAdvance[]> {
  const rows = (await db.query<{ id: string; name: string; advanced: number; applied: number }>(`SELECT s.id, s.name,
      COALESCE((SELECT sum(amount) FROM ledger_entries e WHERE e.supplier_id = s.id AND e.category = 'supplier_advance'), 0) AS advanced,
      COALESCE((SELECT sum(advance_applied) FROM stock_batches b WHERE b.supplier_id = s.id), 0) AS applied
    FROM suppliers s ORDER BY s.name`)).rows;
  return rows.filter((s) => s.advanced > 0 || s.applied > 0).map((s) => ({ ...s, advanced: r2(s.advanced), applied: r2(s.applied), balance: r2(s.advanced - s.applied) }));
}
export async function advanceBalance(db: Q, supplierId: string): Promise<number> {
  const r = (await db.query<{ v: number }>(`SELECT COALESCE((SELECT sum(amount) FROM ledger_entries WHERE supplier_id = $1 AND category = 'supplier_advance'), 0)
    - COALESCE((SELECT sum(advance_applied) FROM stock_batches WHERE supplier_id = $1), 0) AS v`, [supplierId])).rows[0];
  return r2(r.v);
}

// ----- stock, assets, opening position, net worth -----
export async function stockValue(db: Q): Promise<number> {
  const ids = (await db.query<{ id: string }>('SELECT id FROM variants WHERE manage_inventory AND deleted_at IS NULL')).rows.map((r) => r.id);
  const costing = await costVariants(db, ids);
  return r2([...costing.values()].reduce((s, c) => s + c.remaining_value, 0));
}

export async function fixedAssetsValue(db: Q): Promise<number> {
  return r2((await db.query<{ v: number }>('SELECT COALESCE(sum(cost), 0) AS v FROM fixed_assets WHERE NOT is_disposed')).rows[0].v);
}

// What the business was worth when the books started: the balances it opened with, what couriers owed it, the stock
// and equipment it already had, and advances already paid to suppliers.
export async function openingTotal(db: Q): Promise<number> {
  const r = (await db.query<{ v: number }>(`SELECT
    COALESCE((SELECT sum(amount) FROM ledger_entries WHERE category = 'opening_balance'), 0)
    + COALESCE((SELECT sum(amount) FROM courier_opening), 0)
    + COALESCE((SELECT sum(quantity * landed_unit_cost) FROM stock_batches WHERE source = 'opening'), 0)
    + COALESCE((SELECT sum(cost) FROM fixed_assets WHERE is_opening AND NOT is_disposed), 0)
    + COALESCE((SELECT sum(amount) FROM ledger_entries WHERE category = 'supplier_advance' AND account_id IS NULL), 0) AS v`)).rows[0];
  return r2(r.v);
}

export async function capitalTotals(db: Q) {
  const r = (await db.query<{ invested: number; drawn: number }>(`SELECT COALESCE(sum(amount) FILTER (WHERE category = 'capital_contribution'), 0) AS invested,
    COALESCE(sum(amount) FILTER (WHERE category = 'partner_drawing'), 0) AS drawn FROM ledger_entries`)).rows[0];
  return { invested: r2(r.invested), drawn: r2(r.drawn), net: r2(r.invested - r.drawn) };
}

export async function netWorth(db: Q) {
  const accounts = await accountBalances(db);
  const couriers = await courierBalances(db);
  const advances = await supplierAdvances(db);
  const cash = r2(accounts.reduce((s, a) => s + a.balance, 0));
  const courier = r2(couriers.reduce((s, c) => s + c.balance, 0));
  const advance = r2(advances.reduce((s, a) => s + a.balance, 0));
  const stock = await stockValue(db);
  const assets = await fixedAssetsValue(db);
  return { accounts, couriers, advances, cash, courier, advance, stock, assets, total: r2(cash + courier + advance + stock + assets) };
}
