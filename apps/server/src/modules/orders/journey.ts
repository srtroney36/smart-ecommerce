// A product's journey after it was sold, item by item: what they kept, what came back (and in what condition), what
// went out again in its place (the replacement's own progress: its stage, courier and consignment), what never got
// to them (a refused parcel), and the money that went back. The Issues "Cases" view and the order page show it.
import type { Tx } from '../../db/pool.ts';
import { STAGE_SQL } from './state.ts';

type Q = Pick<Tx, 'query'>;
export type JourneyStep =
  | { kind: 'kept'; quantity: number }
  | { kind: 'returned'; quantity: number; status: 'coming' | 'back' | 'called_off'; damaged: number; why: string; at: string; wrong: string | null }
  | { kind: 'not_delivered'; quantity: number; status: 'coming' | 'back'; damaged: number; at: string | null; why: string | null }
  | { kind: 'replacement'; quantity: number; resend: boolean; order_id: string; display_id: number; title: string; variant_title: string | null;
      stage: string; status: string; courier: string | null; consignment_id: string | null; parcel_status: string | null };
export type JourneyItem = { id: string; title: string; variant_title: string | null; thumbnail: string | null; quantity: number; delivered: number; steps: JourneyStep[] };
export type Journey = { open: boolean; items: JourneyItem[]; money: { kind: 'refund' | 'credit' | 'due'; amount: number; note: string | null; at: string }[] };

const DONE = ['delivered', 'settled', 'closed'];

export async function journeys(db: Q, orderIds: string[]): Promise<Map<string, Journey>> {
  const out = new Map<string, Journey>();
  if (!orderIds.length) return out;
  const [items, returns, back, repl, refunds, credits] = await Promise.all([
    db.query<{ id: string; order_id: string; title: string; variant_title: string | null; thumbnail: string | null; quantity: number; delivered_quantity: number;
      returned_quantity: number; variant_id: string | null }>(
      `SELECT id, order_id, title, variant_title, thumbnail, quantity, delivered_quantity, returned_quantity, variant_id FROM order_items WHERE order_id = ANY($1) ORDER BY position`, [orderIds]),
    db.query<{ id: string; order_id: string; kind: string; status: string; created_at: string; received_at: string | null; replacement_order_id: string | null; refund_amount: string;
      items: { order_item_id: string; quantity: number; variant_id?: string | null; damaged?: number }[]; wrong: Record<string, string> | null }>(
      `SELECT r.id, r.order_id, r.kind, r.status, r.created_at, r.received_at, r.replacement_order_id, r.refund_amount, r.items,
         (SELECT json_object_agg(v.id, p.title || CASE WHEN v.title = 'Default' THEN '' ELSE ' · ' || v.title END) FROM jsonb_array_elements(r.items) x
            JOIN variants v ON v.id = x->>'variant_id' JOIN products p ON p.id = v.product_id) AS wrong
       FROM order_returns r WHERE r.order_id = ANY($1) ORDER BY r.created_at`, [orderIds]),
    db.query<{ order_id: string; status: string; at: string | null; issue: string | null; order_item_id: string; quantity: number; damaged_quantity: number }>(
      `SELECT f.order_id, f.status, COALESCE(f.returned_at, f.returning_at) AS at, f.issue, fi.order_item_id, fi.quantity, fi.damaged_quantity
       FROM fulfillments f JOIN fulfillment_items fi ON fi.fulfillment_id = f.id WHERE f.order_id = ANY($1) AND f.status IN ('returning', 'returned') ORDER BY f.created_at`, [orderIds]),
    db.query<{ for_order: string; id: string; display_id: number; status: string; stage: string; title: string; variant_title: string | null; variant_id: string | null;
      quantity: number; replaces_item_id: string | null; parcel: { courier: string; consignment_id: string | null; status: string } | null }>(
      `SELECT o.replaces_order_id AS for_order, o.id, o.display_id, o.status, ${STAGE_SQL} AS stage, ri.title, ri.variant_title, ri.variant_id, ri.quantity, ri.replaces_item_id,
         (SELECT json_build_object('courier', f.courier, 'consignment_id', f.consignment_id, 'status', f.status) FROM fulfillments f
            WHERE f.order_id = o.id AND f.status <> 'cancelled' ORDER BY f.created_at DESC LIMIT 1) AS parcel
       FROM orders o JOIN order_items ri ON ri.order_id = o.id WHERE o.replaces_order_id = ANY($1) AND o.deleted_at IS NULL ORDER BY o.created_at, ri.position`, [orderIds]),
    db.query<{ order_id: string; amount: string; note: string | null; at: string }>(`SELECT order_id, amount, note, at FROM order_transactions WHERE kind = 'refund' AND order_id = ANY($1) ORDER BY at`, [orderIds]),
    db.query<{ order_id: string; data: { amount: number; note?: string }; at: string }>(`SELECT order_id, data, at FROM order_events WHERE kind = 'credited' AND order_id = ANY($1) ORDER BY at`, [orderIds]),
  ]);

  for (const id of orderIds) {
    const its = items.rows.filter((i) => i.order_id === id);
    const rets = returns.rows.filter((r) => r.order_id === id);
    const reps = repl.rows.filter((r) => r.for_order === id);
    const journeyItems: JourneyItem[] = its.map((i) => {
      const steps: JourneyStep[] = [];
      // Never got to them: a parcel refused or not received, coming back or back.
      for (const b of back.rows.filter((x) => x.order_id === id && x.order_item_id === i.id)) {
        steps.push({ kind: 'not_delivered', quantity: b.quantity, status: b.status === 'returning' ? 'coming' : 'back', damaged: b.damaged_quantity, at: b.at, why: b.issue });
      }
      // Sent back after delivery (a return, or the old one of an exchange).
      for (const r of rets) {
        for (const l of r.items.filter((x) => x.order_item_id === i.id)) {
          steps.push({ kind: 'returned', quantity: l.quantity, status: r.status === 'requested' ? 'coming' : r.status === 'received' ? 'back' : 'called_off',
            damaged: l.damaged ?? 0, why: r.kind, at: r.received_at ?? r.created_at, wrong: l.variant_id ? r.wrong?.[l.variant_id] ?? null : null });
        }
      }
      // What went out in its place: named by the line (older replacements: the same product).
      for (const x of reps.filter((x) => x.replaces_item_id ? x.replaces_item_id === i.id : !!x.variant_id && x.variant_id === i.variant_id)) {
        const exchanged = rets.some((r) => r.replacement_order_id === x.id && r.items.some((l) => l.order_item_id === i.id));
        steps.push({ kind: 'replacement', quantity: x.quantity, resend: !exchanged, order_id: x.id, display_id: x.display_id, title: x.title, variant_title: x.variant_title,
          stage: x.status === 'cancelled' ? 'cancelled' : x.stage, status: x.status, courier: x.parcel?.courier ?? null, consignment_id: x.parcel?.consignment_id ?? null, parcel_status: x.parcel?.status ?? null });
      }
      // Kept: delivered, not sent back (nor on the way back).
      const away = rets.filter((r) => r.status === 'requested').flatMap((r) => r.items).filter((l) => l.order_item_id === i.id).reduce((n, l) => n + l.quantity, 0);
      const kept = Math.max(0, i.delivered_quantity - i.returned_quantity - away);
      if (kept > 0) steps.unshift({ kind: 'kept', quantity: kept });
      return { id: i.id, title: i.title, variant_title: i.variant_title, thumbnail: i.thumbnail, quantity: i.quantity, delivered: i.delivered_quantity, steps };
    });
    // A product kept and nothing else happened to it is shown only when something happened to the order's others.
    if (!journeyItems.some((i) => i.steps.some((s) => s.kind !== 'kept'))) for (const i of journeyItems) i.steps = [];
    const open = rets.some((r) => r.status === 'requested') || back.rows.some((b) => b.order_id === id && b.status === 'returning')
      || reps.some((x) => x.status !== 'cancelled' && !DONE.includes(x.stage));
    const money = [
      ...refunds.rows.filter((t) => t.order_id === id).map((t) => ({ kind: 'refund' as const, amount: Number(t.amount), note: t.note, at: t.at })),
      ...credits.rows.filter((c) => c.order_id === id).map((c) => ({ kind: 'credit' as const, amount: Number(c.data.amount), note: c.data.note ?? null, at: c.at })),
      // Promised for when the goods are back.
      ...rets.filter((r) => r.status === 'requested' && Number(r.refund_amount) > 0).map((r) => ({ kind: 'due' as const, amount: Number(r.refund_amount), note: 'when it\'s back', at: r.created_at })),
    ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
    out.set(id, { open, items: journeyItems, money });
  }
  return out;
}
