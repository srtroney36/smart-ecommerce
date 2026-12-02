// Pieces shared by the order screens: the order type, the stage list, settling, packing slips.
// (The order lists themselves, list and cards, are in OrderViews.tsx.)
import { useEffect, useState } from 'react';
import { FulfilStatus, OrderStatus, PaymentStatus } from '../../components/status.tsx';
import { Button, ErrorNote, Input, Modal } from '../../components/ui.tsx';
import { label, taka } from '../../lib/format.ts';

export type IssueSolved = { type: string; note: string | null; at: string; by: string | null };
export type OrderCard = {
  id: string; display_id: number; status: string; payment_status: string; fulfillment_status: string; order_type: string; production_status: string | null;
  source: string; created_via: string; customer_name: string; customer_phone: string; shipping_address: string; shipping_area: string | null; shipping_district: string;
  customer_note: string | null; payment_method: string; subtotal: number; shipping_total: number; discount_total: number; total: number; paid_total: number; outstanding: number;
  on_hold: boolean; hold_reason: string | null; placed_at: string; stage: string; waiting_since: string | null; conversation_id: string | null;
  unallocated: number; stock_in: boolean; settled_at: string | null; customer_alt_phone: string | null; tracking_sent_at: string | null; created_by_name: string | null;
  delivery_timing?: string | null; delivery_date?: string | null;
  items: { id: string; title: string; variant_title: string | null; sku: string | null; thumbnail: string | null; quantity: number; unit_price: number; remaining: number; allocated: boolean }[];
  parcels: { id: string; status: string; courier: string; consignment_id: string | null; tracking_code: string | null; tracking_url?: string | null; courier_status: string | null; issue: string | null; cod_amount: number | null;
    courier_fee: number; fee_confirmed: boolean }[];
  open_flags: { id: string; type: string; note: string | null; follow_up_on: string | null }[];
  // Goods coming back, and an exchange's other side (see queries.ts CARD).
  open_returns?: { id: string; kind: string; write_off: boolean; units: number; refund_amount: number | string; replacement_display_id: number | null }[];
  replaced_by_display_id?: number | null; replaces_display_id?: number | null; old_goods_back?: boolean | null;
  // In the Issues view: when it happened, and the latest event saying what.
  // Flagged, then resolved, with nothing from it still under way: "Issue solved", and how.
  issue_solved?: IssueSolved | null;
  issue_at?: string | null; issue_event?: { kind: string; data: Record<string, unknown>; actor_name: string | null; at: string } | null;
};

export const STAGES = [
  { value: 'flagged', label: 'Flagged', help: 'Flagged for a follow-up: resolve each one: back to its stage, cancel or delete it, delivered directly, or a return or exchange' },
  { value: 'to_confirm', label: 'To confirm', help: 'Placed: call the customer and confirm. Unallocated orders wait here until their stock comes in' },
  { value: 'in_production', label: 'In production', help: 'Pre-orders and custom pieces being made' },
  { value: 'to_pack', label: 'To pack', help: 'Confirmed and in stock: Book courier sends it to Courier booked; Mark as packed (sending it yourself) to Packed; Dispatched sends it straight out to In transit' },
  { value: 'to_ship', label: 'Packed', help: 'Packed without a courier (or the booking failed): book one, or press Dispatched when it leaves' },
  { value: 'courier_booked', label: 'Courier booked', help: 'Booked, waiting for pickup: press Dispatched when the courier takes it (the courier sync also moves it when the courier reports it picked up)' },
  { value: 'in_transit', label: 'In transit', help: 'With the courier until delivered: mark delivered, or the courier sync updates it on its own (every 30 minutes)' },
  { value: 'delivered', label: 'Delivered', help: "Delivered: settle each with what the courier actually charged. Charges the courier stated when booking settle on their own" },
  { value: 'returning', label: 'Coming back', help: 'Refused at the door, or goods a customer is returning or exchanging: mark each received when it arrives, and settle the return charge' },
  { value: 'settled', label: 'Settled', help: "Done: delivered or returned, with the courier's actual charge recorded" },
] as const;
// Tabs that only show while they hold orders (or are open).
export const WHEN_USED: string[] = ['flagged', 'in_production', 'to_ship', 'returning'];
// Tabs where the consignment column shows, and those that also show each parcel's courier charge.
export const CONSIGNMENT_TABS = ['courier_booked', 'in_transit', 'delivered', 'returning', 'settled'];
export const CHARGE_TABS = ['delivered', 'returning', 'settled'];

// Settle an order: enter what the courier actually charged for each parcel that finished its trip, then close it.
export function SettleModal({ order, onClose, onSettle, busy, error }: {
  order: { display_id: number; parcels: { id: string; status: string; courier: string; consignment_id: string | null; courier_fee: number | string }[] } | null;
  onClose: () => void; onSettle: (fees: { parcel_id: string; courier_fee: number }[]) => void; busy?: boolean; error?: unknown;
}) {
  const parcels = (order?.parcels ?? []).filter((p) => ['delivered', 'returning', 'returned'].includes(p.status));
  const [fees, setFees] = useState<Record<string, string>>({});
  useEffect(() => { if (order) setFees(Object.fromEntries(parcels.map((p) => [p.id, String(Number(p.courier_fee))]))); }, [order?.display_id]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = parcels.reduce((n, p) => n + (Number(fees[p.id]) || 0), 0);
  const valid = parcels.every((p) => fees[p.id] !== '' && Number(fees[p.id]) >= 0);
  return (
    <Modal open={!!order} onClose={onClose} title={`Settle order #${order?.display_id ?? ''}`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!valid}
        onClick={() => onSettle(parcels.map((p) => ({ parcel_id: p.id, courier_fee: Number(fees[p.id]) })))}>Settle · {taka(total)} charged</Button></>}>
      <p className="mb-3 text-sm text-ink-soft">Enter what the courier actually charged (from its invoice or payout). It replaces the booked rate in the order's profit.</p>
      <div className="space-y-2">
        {parcels.map((p) => (
          <label key={p.id} className="flex items-center gap-3 rounded-lg border border-line p-3">
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{p.courier === 'manual' ? 'Own delivery' : label(p.courier)} · {label(p.status)}</span>
              <span className="block font-mono text-xs text-ink-mute">{p.consignment_id ?? 'no consignment'}</span>
            </span>
            <span className="text-sm text-ink-mute">৳</span>
            <span className="w-28 shrink-0">
              <Input type="number" min={0} step="1" className="text-right tabular-nums" value={fees[p.id] ?? ''} onChange={(e) => setFees({ ...fees, [p.id]: e.target.value })} aria-label="Courier charge" />
            </span>
          </label>
        ))}
      </div>
      <div className="mt-3"><ErrorNote error={error} /></div>
    </Modal>
  );
}

export const StatusLine = ({ o }: { o: Pick<OrderCard, 'status' | 'payment_status' | 'fulfillment_status' | 'payment_method'> }) => (
  <span className="flex flex-wrap gap-1.5"><OrderStatus s={o.status} /><PaymentStatus s={o.payment_status} method={o.payment_method} /><FulfilStatus s={o.fulfillment_status} /></span>
);

// Packing slips for the packing table: one per page, the address big, what to pack, how much to collect.
export function PackingSlips({ orders, store }: { orders: OrderCard[]; store: { name: string; invoice_phone?: string; order_phone?: string; invoice_address?: string; address?: string } }) {
  return (
    <div className="hidden print:block">
      {orders.map((o) => (
        <div key={o.id} className="break-after-page p-6 text-sm" style={{ breakAfter: 'page' }}>
          <div className="flex justify-between border-b pb-2">
            <div><div className="text-lg font-bold">{store.name}</div><div>{store.invoice_phone || store.order_phone}</div><div>{store.invoice_address || store.address}</div></div>
            <div className="text-right"><div className="text-xl font-bold">#{o.display_id}</div><div>{new Date(o.placed_at).toLocaleDateString('en-GB')}</div></div>
          </div>
          <div className="mt-3"><div className="text-xs uppercase text-slate-500">Deliver to</div>
            <div className="text-lg font-semibold">{o.customer_name} · {o.customer_phone}</div>
            <div className="text-base">{o.shipping_address}{o.shipping_area ? `, ${o.shipping_area}` : ''}, {o.shipping_district}</div></div>
          <table className="mt-4 w-full"><tbody>
            {o.items.map((i) => <tr key={i.id} className="border-b"><td className="py-1">☐ {i.title}{i.variant_title ? ` — ${i.variant_title}` : ''}{i.sku ? ` [${i.sku}]` : ''}</td><td className="text-right font-semibold">× {i.quantity}</td></tr>)}
          </tbody></table>
          <div className="mt-4 text-right text-lg">Collect: <b>{taka(o.outstanding)}</b> {o.outstanding === 0 && '(paid)'}</div>
          {o.customer_note && <div className="mt-2 rounded border p-2">Note: {o.customer_note}</div>}
        </div>
      ))}
    </div>
  );
}
