// Booking parcels with a courier and following them. A status the courier reports performs the real action on
// the parcel (orders/service.ts parcelAction): picked up → shipped (stock leaves), delivered → delivered (the COD is
// recorded), returned / cancelled after pickup → returning. Anything odd becomes a "Courier issue" flag on the
// order, which clears itself when the parcel moves on.
import type { Ctx } from '../../context.ts';
import { badRequest, conflict, notFound } from '../../lib/errors.ts';
import type { Actor } from '../../http.ts';
import { addFlag, parcelAction, resolveFlag, runOrderTx } from '../orders/service.ts';
import { beginStep } from '../orders/steps.ts';
import { COURIER_ADAPTERS, isCourier, type CourierState } from './adapters.ts';

const COURIER_ACTOR: Actor = { id: null, name: 'courier update' };

// Whether a courier can take bookings now (switched on, its keys set), checked before anything is packed for it.
export async function courierReady(ctx: Ctx, courier: string) {
  if (!isCourier(courier)) throw badRequest('unknown_courier', 'Choose Steadfast, RedX or Pathao');
  const adapter = COURIER_ADAPTERS[courier];
  const s = await ctx.settings.get('couriers');
  if (!s.enabled[courier]) throw conflict('courier_disabled', `${adapter.name} is switched off in Settings → Couriers`);
  if (!adapter.configured(ctx.config)) throw conflict('courier_not_configured', `${adapter.name}'s API keys are not set on the server`);
  return { adapter, settings: s };
}

export async function bookParcel(ctx: Ctx, parcelId: string, courier: string, actor: Actor) {
  const { adapter, settings: s } = await courierReady(ctx, courier);
  const p = (await ctx.db.query<{ id: string; order_id: string; status: string; consignment_id: string | null; cod_amount: number | null; display_id: number;
    customer_name: string; customer_phone: string; customer_alt_phone: string | null; shipping_address: string; shipping_area: string | null; shipping_district: string; customer_note: string | null;
    units: number; grams: number | null; titles: string; on_hold: boolean; order_status: string }>(
    `SELECT f.id, f.order_id, f.status, f.consignment_id, f.cod_amount, o.display_id, o.on_hold, o.status AS order_status, o.customer_name, o.customer_phone, o.customer_alt_phone, o.shipping_address, o.shipping_area,
       o.shipping_district, o.customer_note,
       (SELECT COALESCE(sum(fi.quantity), 0)::int FROM fulfillment_items fi WHERE fi.fulfillment_id = f.id) AS units,
       (SELECT sum(fi.quantity * COALESCE(v.weight_grams, 0)) FROM fulfillment_items fi JOIN order_items i ON i.id = fi.order_item_id LEFT JOIN variants v ON v.id = i.variant_id WHERE fi.fulfillment_id = f.id) AS grams,
       (SELECT string_agg(i.title, ', ') FROM fulfillment_items fi JOIN order_items i ON i.id = fi.order_item_id WHERE fi.fulfillment_id = f.id) AS titles
     FROM fulfillments f JOIN orders o ON o.id = f.order_id WHERE f.id = $1`, [parcelId])).rows[0];
  if (!p) throw notFound('No such parcel');
  if (p.status !== 'packed') throw conflict('not_packed', 'Only a packed parcel can be booked');
  if (p.consignment_id) throw conflict('already_booked', 'This parcel is already booked; cancel it at the courier and rebook');
  if (p.on_hold) throw conflict('on_hold', 'The order is on hold: release the hold first');
  if (p.order_status !== 'confirmed') throw conflict('not_open', `The order is ${p.order_status}`);
  let booked;
  try {
    booked = await adapter.book(ctx.config, {
      invoice: String(p.display_id), name: p.customer_name, phone: p.customer_phone, alt_phone: p.customer_alt_phone, address: p.shipping_address, area: p.shipping_area,
      district: p.shipping_district, cod_amount: Number(p.cod_amount ?? 0), note: [s.pickup_note, p.customer_note].filter(Boolean).join(' | ').slice(0, 250),
      weight_kg: Math.max(0.5, Number(p.grams ?? 0) / 1000), item_count: p.units, description: p.titles.slice(0, 200),
    }, ctx.fetch);
  } catch (e) {
    const msg = String((e as Error).message).slice(0, 300);
    await ctx.db.query('UPDATE fulfillments SET issue = $2 WHERE id = $1', [parcelId, `Booking failed: ${msg}`]);
    throw conflict('booking_failed', msg);
  }
  const rate = s.rates[courier];
  const fee = booked.delivery_charge ?? (rate ? (p.shipping_district.toLowerCase() === 'dhaka' ? rate.inside_dhaka : rate.outside_dhaka) : 0);
  await runOrderTx(ctx, async (tx, emit) => {
    await beginStep(tx, p.order_id); // booking is a step: reverting it clears the booking here (the courier keeps theirs)
    // fee_confirmed: the courier stated its charge, so the order can settle on its own once delivered.
    await tx.query(`UPDATE fulfillments SET courier = $2, consignment_id = $3, tracking_code = $4, tracking_url = $5, courier_fee = $6, courier_state = 'pending',
      booked_at = now(), issue = NULL, last_synced_at = now(), fee_confirmed = $7 WHERE id = $1`,
    [parcelId, courier, booked.consignment_id, booked.tracking_code, booked.tracking_url, fee, booked.delivery_charge !== undefined]);
    await tx.query('INSERT INTO order_events (order_id, kind, data, actor_id, actor_name) VALUES ($1, $2, $3, $4, $5)',
      [p.order_id, 'courier_booked', JSON.stringify({ parcel: parcelId, courier, consignment_id: booked.consignment_id, tracking_code: booked.tracking_code }), actor.id, actor.name]);
    emit('order.updated', { order_id: p.order_id });
  });
  return booked;
}

// Apply what a courier says about a parcel (from the sync job or a courier webhook).
export async function applyCourierStatus(ctx: Ctx, parcelId: string, state: CourierState, rawStatus: string) {
  const p = (await ctx.db.query<{ id: string; order_id: string; status: string; courier_state: string | null }>(
    'SELECT id, order_id, status, courier_state FROM fulfillments WHERE id = $1', [parcelId])).rows[0];
  if (!p) return;
  await ctx.db.query('UPDATE fulfillments SET courier_status = $2, courier_state = $3, last_synced_at = now() WHERE id = $1', [parcelId, rawStatus, state]);
  if (state === p.courier_state && state !== 'unknown') return;
  const act = async (a: Parameters<typeof parcelAction>[2], b = {}) =>
    runOrderTx(ctx, (tx, emit) => parcelAction(tx, parcelId, a, { ...b, by_courier: true }, COURIER_ACTOR, emit)).catch((e) => ctx.log.warn({ parcel: parcelId, action: a, error: String(e?.message ?? e) }, 'courier status not applied'));
  // (A flag that can't be added, e.g. the order was cancelled meanwhile, never stops the status being applied.)
  const flag = async (note: string) =>
    runOrderTx(ctx, async (tx, emit) => {
      await tx.query('UPDATE fulfillments SET issue = $2 WHERE id = $1', [parcelId, note]);
      await addFlag(tx, p.order_id, { type: 'courier_issue', note, source: 'courier' }, COURIER_ACTOR, emit);
    }).catch((e) => ctx.log.warn({ parcel: parcelId, error: String(e?.message ?? e) }, 'courier flag not added'));
  if (state === 'in_transit' && p.status === 'packed') await act('ship');
  else if (state === 'delivered' && (p.status === 'packed' || p.status === 'shipped')) await act('deliver');
  else if ((state === 'returned' || state === 'cancelled') && (p.status === 'shipped' || p.status === 'delivered')) {
    await act('mark_returning', { reason: `Courier: ${rawStatus}` });
    await flag(`Parcel ${rawStatus} by the courier: receive it when it is back`);
  } else if (state === 'cancelled' && p.status === 'packed') {
    await flag(`The courier cancelled the booking (${rawStatus}). Rebook or cancel the parcel.`);
  }
  // Moving on clears a courier issue.
  if (state === 'in_transit' || state === 'delivered') {
    await ctx.db.query(`UPDATE fulfillments SET issue = NULL WHERE id = $1 AND issue IS NOT NULL AND issue NOT LIKE 'Booking failed%'`, [parcelId]);
    // (Through resolveFlag, so the timeline and Issues → Resolved say so.)
    const open = (await ctx.db.query<{ id: string }>(`SELECT id FROM order_flags WHERE order_id = $1 AND type = 'courier_issue' AND source = 'courier' AND status = 'open'`, [p.order_id])).rows;
    for (const f of open) await runOrderTx(ctx, (tx, emit) => resolveFlag(tx, f.id, true, 'Courier: parcel moving again', COURIER_ACTOR, emit));
  }
}

// One pass over every parcel a courier still has. The job (every 30 minutes) skips parcels checked in the last 20;
// "Sync now" in the admin (force) checks them all.
export async function syncCouriers(ctx: Ctx, o: { force?: boolean } = {}) {
  const open = (await ctx.db.query<{ id: string; courier: string; consignment_id: string }>(
    `SELECT id, courier, consignment_id FROM fulfillments WHERE consignment_id IS NOT NULL AND status IN ('packed', 'shipped')
     AND ($1 OR last_synced_at IS NULL OR last_synced_at < now() - interval '20 minutes') ORDER BY last_synced_at NULLS FIRST LIMIT 300`, [!!o.force])).rows;
  let applied = 0;
  for (const p of open) {
    if (!isCourier(p.courier) || !COURIER_ADAPTERS[p.courier].configured(ctx.config)) continue;
    try {
      const s = await COURIER_ADAPTERS[p.courier].status(ctx.config, p.consignment_id, ctx.fetch);
      await applyCourierStatus(ctx, p.id, s.state, s.raw_status);
      applied++;
    } catch (e) {
      ctx.log.warn({ parcel: p.id, error: String((e as Error).message) }, 'courier sync failed');
    }
  }
  return { checked: open.length, applied };
}
