// Courier money. The courier collects COD and keeps it in its app; now and then we cash the balance out to the bank and
// the courier sends a statement listing the consignments that payment cleared. We record each payout (the money lands
// in an account) with that list. What a courier still owes us comes from its delivered parcels (books.ts), so the
// balance is right even when a statement is entered late; the list lets us see which parcels a payout covered, what it
// should have been, and which delivered parcels are still waiting to be paid.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import type { Q } from './books.ts';
import { badRequest, notFound } from '../../lib/errors.ts';
import { newId } from '../../lib/ids.ts';
import { shopDay, shopDayStart } from '../../lib/time.ts';
import { actorOf, parse, requireStaff } from '../../http.ts';
import { booksStart, courierBalances, courierLabel, mirror, r2 } from './books.ts';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const courierKey = z.string().trim().toLowerCase().regex(/^[a-z0-9_-]{2,30}$/);
const Payout = z.object({
  courier: courierKey, paid_date: day, amount: z.number().positive().max(1e10), account_id: z.string().nullable().optional(),
  reference: z.string().max(200).nullable().optional(), note: z.string().max(500).nullable().optional(),
  // Consignment ids or tracking codes from the courier's statement.
  consignments: z.array(z.string().trim().min(1).max(80)).max(2000).default([]),
});

type Parcel = { id: string; courier: string; consignment_id: string | null; tracking_code: string | null; status: string; cod_amount: number | null; courier_fee: number;
  display_id: string | number; delivered_at: Date | null };
// What a parcel is worth to the courier's balance: the COD it collected less its fee; a returned parcel only costs its fee.
const expected = (p: Pick<Parcel, 'status' | 'cod_amount' | 'courier_fee'>) =>
  p.status === 'delivered' ? Number(p.cod_amount ?? 0) - Number(p.courier_fee) : p.status === 'returned' ? -Number(p.courier_fee) : 0;

// Which parcels a payout's list names, what they add up to, and which names matched nothing.
async function covered(db: Q, courier: string, refs: string[]) {
  if (!refs.length) return { parcels: [] as { id: string; order: string | number; ref: string | null; status: string; expected: number }[], unmatched: [] as string[], expected: 0 };
  const lower = refs.map((r) => r.toLowerCase());
  const rows = (await db.query<Parcel>(`SELECT f.id, f.courier, f.consignment_id, f.tracking_code, f.status, f.cod_amount, f.courier_fee, o.display_id, f.delivered_at
    FROM fulfillments f JOIN orders o ON o.id = f.order_id WHERE f.courier = $1 AND (lower(f.consignment_id) = ANY($2) OR lower(f.tracking_code) = ANY($2)) ORDER BY f.delivered_at`, [courier, lower])).rows;
  const seen = new Set(rows.flatMap((p) => [p.consignment_id, p.tracking_code]).filter(Boolean).map((x) => String(x).toLowerCase()));
  return {
    parcels: rows.map((p) => ({ id: p.id, order: p.display_id, ref: p.consignment_id ?? p.tracking_code, status: p.status, expected: r2(expected(p)) })),
    unmatched: refs.filter((r) => !seen.has(r.toLowerCase())),
    expected: r2(rows.reduce((s, p) => s + expected(p), 0)),
  };
}

export function registerCourierBooks(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const R = { preHandler: requireStaff('accounting:read') };
  const W = { preHandler: requireStaff('accounting:write') };
  const D = { preHandler: requireStaff('accounting:delete') };
  const pid = (req: { params: unknown }) => (req.params as { id: string }).id;

  app.get('/admin/accounting/couriers', R, async () => {
    const start = await booksStart(db);
    const payouts = (await db.query<{ id: string; courier: string; paid_date: string; amount: number; account_id: string; account_name: string; reference: string | null; note: string | null; consignments: string[] }>(
      `SELECT p.id, p.courier, p.paid_date::text AS paid_date, p.amount, p.account_id, a.name AS account_name, p.reference, p.note, p.consignments
       FROM courier_payouts p JOIN accounts a ON a.id = p.account_id ORDER BY p.paid_date DESC, p.created_at DESC LIMIT 60`)).rows;
    const detailed = [];
    for (const p of payouts) {
      const c = await covered(db, p.courier, p.consignments);
      detailed.push({ ...p, label: courierLabel(p.courier), parcels: c.parcels.length, unmatched: c.unmatched, expected: c.parcels.length ? c.expected : null,
        // Received less what its parcels were worth: negative means the courier deducted more than we expected.
        difference: c.parcels.length ? r2(Number(p.amount) - c.expected) : null });
    }
    // Delivered parcels no payout has listed yet: the money still to come, oldest first.
    const awaiting = (await db.query<Parcel>(`SELECT f.id, f.courier, f.consignment_id, f.tracking_code, f.status, f.cod_amount, f.courier_fee, o.display_id, f.delivered_at
      FROM fulfillments f JOIN orders o ON o.id = f.order_id
      WHERE o.deleted_at IS NULL AND f.courier <> 'manual' AND f.status = 'delivered' AND ($1::timestamptz IS NULL OR f.delivered_at >= $1)
        AND NOT EXISTS (SELECT 1 FROM courier_payouts p, unnest(p.consignments) r WHERE p.courier = f.courier AND lower(r) IN (lower(f.consignment_id), lower(f.tracking_code)))
      ORDER BY f.delivered_at LIMIT 500`, [start ? shopDayStart(start) : null])).rows;
    const adjustments = (await db.query(`SELECT id, courier, adj_date::text AS adj_date, amount, note FROM courier_adjustments ORDER BY adj_date DESC, created_at DESC LIMIT 60`)).rows
      .map((a) => ({ ...a, label: courierLabel(String(a.courier)) }));
    return {
      start_date: start, couriers: await courierBalances(db), payouts: detailed, adjustments,
      awaiting: awaiting.map((p) => ({ id: p.id, courier: p.courier, order: p.display_id, ref: p.consignment_id ?? p.tracking_code, delivered_at: p.delivered_at, cod: Number(p.cod_amount ?? 0), fee: Number(p.courier_fee), expected: r2(expected(p)) })),
    };
  });

  const savePayout = async (id: string | null, b: z.infer<typeof Payout>, actor: string | null) => db.tx(async (tx) => {
    const payoutId = id ?? newId('payout');
    // The same consignment twice in a list is one parcel.
    const refs = [...new Map(b.consignments.map((r) => [r.toLowerCase(), r])).values()];
    const account = (await tx.query<{ id: string }>('SELECT id FROM accounts WHERE id = $1', [b.account_id ?? ''])).rows[0]?.id ?? null;
    if (b.account_id && !account) throw badRequest('unknown_account', 'No such account');
    const vals = [b.courier, b.paid_date, b.amount, b.reference ?? null, b.note ?? null, refs];
    if (id) {
      const r = await tx.query('UPDATE courier_payouts SET courier = $2, paid_date = $3, amount = $4, reference = $5, note = $6, consignments = $7 WHERE id = $1', [id, ...vals]);
      if (!r.rowCount) throw notFound('No such payout');
      if (account) await tx.query('UPDATE courier_payouts SET account_id = $2 WHERE id = $1', [id, account]);
    } else {
      const acct = account ?? (await tx.query<{ id: string }>('SELECT id FROM accounts WHERE is_active ORDER BY is_default DESC, created_at LIMIT 1')).rows[0]?.id;
      if (!acct) throw badRequest('no_account', 'Add an account (cash, bank, bKash) first');
      await tx.query('INSERT INTO courier_payouts (id, courier, paid_date, amount, reference, note, consignments, account_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)', [payoutId, ...vals, acct, actor]);
    }
    const acct = (await tx.query<{ account_id: string }>('SELECT account_id FROM courier_payouts WHERE id = $1', [payoutId])).rows[0].account_id;
    await mirror(tx, 'courier_payout', payoutId, { date: b.paid_date, amount: b.amount, description: `${courierLabel(b.courier)} payout`, reference: b.reference }, actor, acct);
    return payoutId;
  });
  app.post('/admin/accounting/couriers/payouts', W, async (req) => ({ id: await savePayout(null, parse(Payout, req.body), actorOf(req).id) }));
  app.post('/admin/accounting/couriers/payouts/:id', W, async (req) => ({ id: await savePayout(pid(req), parse(Payout, req.body), actorOf(req).id) }));
  app.delete('/admin/accounting/couriers/payouts/:id', D, async (req) => {
    await db.tx(async (tx) => {
      const r = await tx.query('DELETE FROM courier_payouts WHERE id = $1', [pid(req)]);
      if (!r.rowCount) throw notFound('No such payout');
      await mirror(tx, 'courier_payout', pid(req), null, null);
    });
    return { ok: true };
  });

  // A correction to what a courier owes: a deduction we did not expect, or "make our balance match the courier's app":
  // give the balance the app shows and the difference is written down, so it stays visible in profit.
  app.post('/admin/accounting/couriers/adjustments', W, async (req) => {
    const b = parse(z.object({ courier: courierKey, adj_date: day.optional(), amount: z.number().min(-1e10).max(1e10).optional(), target_balance: z.number().min(-1e10).max(1e10).optional(),
      note: z.string().max(300).nullable().optional() }), req.body);
    if ((b.amount === undefined) === (b.target_balance === undefined)) throw badRequest('amount_or_balance', 'Give either the amount or the balance the courier shows');
    return db.tx(async (tx) => {
      const now = (await courierBalances(tx)).find((c) => c.courier === b.courier)?.balance ?? 0;
      const amount = b.amount ?? r2(b.target_balance! - now);
      if (Math.abs(amount) < 0.005) return { difference: 0 };
      await tx.query('INSERT INTO courier_adjustments (id, courier, adj_date, amount, note, created_by) VALUES ($1, $2, $3, $4, $5, $6)',
        [newId('courierAdjustment'), b.courier, b.adj_date ?? shopDay(), amount, b.note || (b.target_balance !== undefined ? `Matched to the balance in the ${courierLabel(b.courier)} app (৳${b.target_balance})` : null), actorOf(req).id]);
      return { difference: amount };
    });
  });
  app.delete('/admin/accounting/couriers/adjustments/:id', D, async (req) => {
    const r = await db.query('DELETE FROM courier_adjustments WHERE id = $1', [pid(req)]);
    if (!r.rowCount) throw notFound('No such correction');
    return { ok: true };
  });
}
