// Resolving a flagged order: clear its flags and say how it ended — back to work where it was, cancelled, deleted
// (entered by mistake), or delivered directly by the shop with what that cost and what was collected.
import type { Ctx } from '../../context.ts';
import type { Tx } from '../../db/pool.ts';
import { conflict } from '../../lib/errors.ts';
import type { Actor } from '../../http.ts';
import {
  cancelOrder, confirmOrder, createParcel, deleteOrder, loadState, parcelAction, recordPayment, resolveFlag, setHold, setProduction, settleOrder,
} from './service.ts';
import { isProductionType, remainingToFulfil } from './state.ts';

type Emit = Parameters<typeof cancelOrder>[4];

export type Resolution =
  | { outcome: 'return'; note?: string | null }
  | { outcome: 'cancel'; note?: string | null }
  | { outcome: 'delete'; note?: string | null }
  | { outcome: 'delivered'; note?: string | null; delivery_cost: number; payment?: { amount: number; method: string } | null };

const SAID: Record<Resolution['outcome'], string> = { return: 'Back to work', cancel: 'Cancelled', delete: 'Deleted', delivered: 'Delivered directly' };

export async function resolveOrder(ctx: Ctx, tx: Tx, id: string, r: Resolution, actor: Actor, emit: Emit) {
  const flags = (await tx.query<{ id: string }>(`SELECT id FROM order_flags WHERE order_id = $1 AND status = 'open'`, [id])).rows;
  const note = `${SAID[r.outcome]}${r.note?.trim() ? `: ${r.note.trim()}` : ''}`;
  for (const f of flags) await resolveFlag(tx, f.id, true, note, actor, emit);
  if (r.outcome === 'cancel') await cancelOrder(tx, id, { reason: r.note?.trim() || 'Resolved from a flag', refund_later: true }, actor, emit);
  if (r.outcome === 'delete') await deleteOrder(tx, id, actor);
  if (r.outcome === 'delivered') await deliverDirectly(ctx, tx, id, r, actor, emit);
}

// The shop took it to the customer itself: whatever isn't packed yet goes in a parcel of its own, every parcel is
// delivered (the money is recorded as collected here, not by a courier), the delivery cost is the order's courier
// charge, and the order is settled.
async function deliverDirectly(ctx: Ctx, tx: Tx, id: string, r: Extract<Resolution, { outcome: 'delivered' }>, actor: Actor, emit: Emit) {
  let { row, state } = await loadState(tx, id);
  if (state.status !== 'pending' && state.status !== 'confirmed') throw conflict('not_open', 'Only an open order can be delivered');
  if (state.on_hold) await setHold(tx, id, false, null, actor, emit);
  if (state.status === 'pending') await confirmOrder(tx, id, actor, emit); // takes the stock (refused if it isn't there)
  if (isProductionType(row.order_type) && row.production_status !== 'ready') await setProduction(tx, id, 'ready', {}, actor, emit);
  ({ row, state } = await loadState(tx, id));
  let costOn: string | null = null;
  if ([...remainingToFulfil(state).values()].some((n) => n > 0)) {
    costOn = await createParcel(tx, ctx, id, { courier: 'manual', courier_fee: r.delivery_cost, cod_amount: 0, note: 'Delivered directly' }, actor, emit);
  }
  const live = (await tx.query<{ id: string }>(`SELECT id FROM fulfillments WHERE order_id = $1 AND status IN ('packed', 'shipped') ORDER BY created_at`, [id])).rows;
  if (!live.length) throw conflict('nothing_to_deliver', 'Nothing is left to deliver on this order');
  if (!costOn) {
    costOn = live[0].id;
    await tx.query('UPDATE fulfillments SET courier_fee = $2 WHERE id = $1', [costOn, r.delivery_cost]);
  }
  await tx.query('UPDATE fulfillments SET cod_amount = 0 WHERE id = ANY($1)', [live.map((p) => p.id)]);
  for (const p of live) await parcelAction(tx, p.id, 'deliver', {}, actor, emit);
  if (r.payment && r.payment.amount > 0) await recordPayment(tx, id, { amount: r.payment.amount, method: r.payment.method, note: 'Collected on direct delivery' }, actor, emit);
  await settleOrder(tx, id, {}, actor, emit);
}
