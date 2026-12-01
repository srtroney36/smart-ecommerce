// Pieces shared by the order screens: the order card, the stage list, packing slips.
import { Link } from 'react-router-dom';
import { Channel, FulfilStatus, OrderStatus, ParcelStatus, PaymentStatus } from '../../components/status.tsx';
import { Badge, clsx } from '../../components/ui.tsx';
import { ago, label, taka } from '../../lib/format.ts';

export type OrderCard = {
  id: string; display_id: number; status: string; payment_status: string; fulfillment_status: string; order_type: string; production_status: string | null;
  source: string; created_via: string; customer_name: string; customer_phone: string; shipping_address: string; shipping_area: string | null; shipping_district: string;
  customer_note: string | null; payment_method: string; subtotal: number; shipping_total: number; discount_total: number; total: number; paid_total: number; outstanding: number;
  on_hold: boolean; hold_reason: string | null; placed_at: string; stage: string; waiting_since: string | null; conversation_id: string | null;
  items: { id: string; title: string; variant_title: string | null; sku: string | null; thumbnail: string | null; quantity: number; unit_price: number; remaining: number }[];
  parcels: { id: string; status: string; courier: string; consignment_id: string | null; tracking_code: string | null; courier_status: string | null; issue: string | null; cod_amount: number | null }[];
  open_flags: { id: string; type: string; note: string | null; follow_up_on: string | null }[];
};

export const STAGES = [
  { value: 'to_confirm', label: 'To confirm', help: 'Placed: call the customer and confirm' },
  { value: 'in_production', label: 'In production', help: 'Pre-orders and custom pieces being made' },
  { value: 'to_pack', label: 'To pack', help: 'Confirmed: pack and book the courier' },
  { value: 'to_ship', label: 'Packed', help: 'Waiting for the courier to pick up' },
  { value: 'in_transit', label: 'In transit', help: 'With the courier' },
  { value: 'returning', label: 'Coming back', help: 'Refused or returned: receive it when it arrives' },
  { value: 'to_collect', label: 'To collect', help: 'Delivered, money still owed' },
  { value: 'done', label: 'Done today', help: 'Completed or cancelled today' },
] as const;

export function OrderCardRow({ o, selected, onSelect }: { o: OrderCard; selected?: boolean; onSelect?: (v: boolean) => void }) {
  const parcel = o.parcels[o.parcels.length - 1];
  return (
    <div className={clsx('flex gap-3 px-4 py-3 transition hover:bg-slate-50', selected && 'bg-brand-soft/60')}>
      {onSelect && <input type="checkbox" className="mt-1 h-4 w-4 accent-brand" checked={!!selected} onChange={(e) => onSelect(e.target.checked)} aria-label={`Select order ${o.display_id}`} />}
      <Link to={`/orders/${o.id}`} className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[1fr_auto]">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold">#{o.display_id}</span>
            <span className="truncate">{o.customer_name}</span>
            <span className="text-sm text-ink-mute">{o.customer_phone}</span>
            <Channel c={o.source} />
            {o.created_via === 'ai' && <Badge tone="brand">✦ AI</Badge>}
            {o.order_type !== 'ready_stock' && <Badge tone="purple">{label(o.order_type)}</Badge>}
            {o.on_hold && <Badge tone="orange">On hold{o.hold_reason ? `: ${o.hold_reason}` : ''}</Badge>}
            {o.open_flags.map((f) => <Badge key={f.id} tone="red">⚑ {label(f.type)}{f.follow_up_on ? ` · ${f.follow_up_on}` : ''}</Badge>)}
          </div>
          <div className="truncate text-sm text-ink-soft">{o.shipping_address}{o.shipping_area ? `, ${o.shipping_area}` : ''}, <b>{o.shipping_district}</b></div>
          <div className="flex flex-wrap items-center gap-1.5">
            {o.items.slice(0, 4).map((i) => (
              <span key={i.id} className="inline-flex items-center gap-1.5 rounded-md bg-slate-100 py-0.5 pl-0.5 pr-2 text-xs">
                {i.thumbnail ? <img src={i.thumbnail} alt="" className="h-5 w-5 rounded object-cover" /> : <span className="h-5 w-5 rounded bg-slate-200" />}
                {i.quantity} × {i.title}{i.variant_title ? ` (${i.variant_title})` : ''}
              </span>
            ))}
            {o.items.length > 4 && <span className="text-xs text-ink-mute">+{o.items.length - 4} more</span>}
          </div>
          {o.customer_note && <div className="text-xs text-amber-800">Note: {o.customer_note}</div>}
        </div>
        <div className="flex flex-row flex-wrap items-center gap-2 sm:flex-col sm:items-end">
          <span className="font-semibold tabular-nums">{taka(o.total)}</span>
          <PaymentStatus s={o.payment_status} method={o.payment_method} />
          {parcel ? <span className="flex items-center gap-1"><ParcelStatus s={parcel.status} /><span className="text-xs text-ink-mute">{parcel.courier !== 'manual' ? label(parcel.courier) : ''}{parcel.courier_status ? ` · ${parcel.courier_status}` : ''}</span></span>
            : <span className="text-xs text-ink-mute">waiting {ago(o.waiting_since ?? o.placed_at).replace(' ago', '')}</span>}
          {parcel?.issue && <span className="max-w-[16rem] truncate text-xs text-red-600" title={parcel.issue}>⚠ {parcel.issue}</span>}
        </div>
      </Link>
    </div>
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
