// Taking an order by hand (phone, chat, the counter): customer, address, items, a live total, an optional advance.
// Used by New order and by the inbox's "Create order" from a chat.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ProductPicker } from '../../components/ProductPicker.tsx';
import { Button, ErrorNote, Field, Input, Select, Textarea, Toggle, clsx } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { taka } from '../../lib/format.ts';

export type Line = { variant_id: string | null; title: string; variant_title: string | null; quantity: number; unit_price: number; available: number | null };
export type OrderDraft = {
  customer: { name: string; phone: string; alt_phone: string }; shipping: { address: string; area: string; district: string }; items: Line[];
  source: string; status: 'pending' | 'confirmed'; order_type: '' | 'pre_order'; customer_note: string; // order_type '': automatic from the items
  shipping_override: string; discount: string; advance: { amount: string; method: string; reference: string };
  // Billing: the delivery address unless switched off, then its own name, mobile and address.
  billing_same: boolean; billing: { name: string; phone: string; address: string; area: string; district: string };
};
export const emptyDraft = (): OrderDraft => ({
  customer: { name: '', phone: '', alt_phone: '' }, shipping: { address: '', area: '', district: '' }, items: [], source: 'facebook', status: 'confirmed', order_type: '',
  customer_note: '', shipping_override: '', discount: '', advance: { amount: '', method: 'bkash', reference: '' },
  billing_same: true, billing: { name: '', phone: '', address: '', area: '', district: '' },
});

// Where a hand-taken order came from (Messenger chats arrive through the inbox, so it isn't offered here).
const ORDER_SOURCES: [string, string][] = [['facebook', 'Facebook'], ['instagram', 'Instagram'], ['whatsapp', 'WhatsApp'], ['tiktok', 'TikTok'],
  ['phone', 'Phone'], ['walk_in', 'Walk-in'], ['other', 'Other']];

export function OrderForm({ draft, setDraft, submitLabel, onSubmit, busy, error, hideSource }: {
  draft: OrderDraft; setDraft: (d: OrderDraft) => void; submitLabel: string; onSubmit: () => void; busy?: boolean; error?: unknown; hideSource?: boolean;
}) {
  const districts = useQuery({ queryKey: ['districts'], queryFn: () => api<{ districts: string[] }>('/store/districts'), staleTime: Infinity });
  // The delivery charges set in Settings → Delivery charges, offered as one-tap presets.
  const zones = useQuery({ queryKey: ['shipping-zones'], queryFn: () => api<{ zones: { id: string; name: string; base_fee: number | string; button_label?: string }[] }>('/store/shipping/zones'), staleTime: 60_000 });
  const [quote, setQuote] = useState<{ subtotal: number; shipping_total: number; discount_total: number; total: number; zone: string | null; order_type?: string } | null>(null);
  const [quoteErr, setQuoteErr] = useState<unknown>(null);
  const d = draft;
  const set = (patch: Partial<OrderDraft>) => setDraft({ ...d, ...patch });
  const setBill = (patch: Partial<OrderDraft['billing']>) => set({ billing: { ...d.billing, ...patch } });
  useEffect(() => {
    if (!d.items.length || !d.shipping.district) { setQuote(null); return; }
    const t = setTimeout(() => {
      post('/admin/orders/quote', { items: d.items.map((i) => ({ variant_id: i.variant_id, quantity: i.quantity, unit_price: i.unit_price, title: i.title })),
        shipping: { address: d.shipping.address.trim().length >= 3 ? d.shipping.address : 'to be given', district: d.shipping.district }, shipping_total: d.shipping_override ? Number(d.shipping_override) : undefined,
        discount_total: d.discount ? Number(d.discount) : undefined, order_type: d.order_type || undefined })
        .then((q) => { setQuote(q); setQuoteErr(null); }).catch(setQuoteErr);
    }, 300);
    return () => clearTimeout(t);
  }, [JSON.stringify(d.items), d.shipping.district, d.shipping_override, d.discount, d.order_type]);
  const short = d.items.some((i) => i.available !== null && i.quantity > i.available);
  // What the delivery line says: the district's zone when automatic, else the picked preset (or "set by hand").
  const deliveryNote = !d.shipping_override ? quote?.zone ?? null
    : zones.data?.zones.find((z) => String(Number(z.base_fee)) === d.shipping_override)?.name ?? 'set by hand';
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
      <div className="space-y-5">
        <section className="space-y-3">
          <h3 className="text-sm font-semibold">Items</h3>
          <ProductPicker onPick={(v) => set({ items: [...d.items, { variant_id: v.variant_id, title: v.title, variant_title: v.variant_title, quantity: 1, unit_price: v.price, available: v.available }] })} />
          {d.items.map((i, k) => (
            <div key={k} className="flex flex-wrap items-start gap-2 rounded-lg border border-line p-2">
              <span className="min-w-[10rem] flex-1 text-sm">{i.variant_id ? <>{i.title}{i.variant_title && <span className="text-ink-mute"> · {i.variant_title}</span>}</> :
                <Input value={i.title} placeholder="Custom item" onChange={(e) => set({ items: d.items.map((x, j) => (j === k ? { ...x, title: e.target.value } : x)) })} />}
                {i.available !== null && <span className={`block text-xs ${i.quantity > i.available ? 'text-red-600' : 'text-ink-mute'}`}>{i.available} left</span>}</span>
              <span className="w-20 shrink-0"><Input type="number" min={1} value={i.quantity} onChange={(e) => set({ items: d.items.map((x, j) => (j === k ? { ...x, quantity: Math.max(1, Number(e.target.value)) } : x)) })} aria-label="Quantity" /><span className="mt-0.5 block text-xs text-ink-mute">Qty</span></span>
              <span className="w-28 shrink-0"><Input type="number" min={0} value={i.unit_price} onChange={(e) => set({ items: d.items.map((x, j) => (j === k ? { ...x, unit_price: Number(e.target.value) } : x)) })} aria-label="Unit price" /><span className="mt-0.5 block text-xs text-ink-mute">Price</span></span>
              <button type="button" className="px-2 pt-2 text-ink-mute hover:text-red-600" onClick={() => set({ items: d.items.filter((_, j) => j !== k) })} aria-label="Remove">✕</button>
            </div>
          ))}
          <Button size="sm" type="button" onClick={() => set({ items: [...d.items, { variant_id: null, title: '', variant_title: null, quantity: 1, unit_price: 0, available: null }] })}>+ Custom item</Button>
          {short && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">◇ Some items have less stock than ordered. The order is taken <b>unallocated</b>: it waits in <b>To confirm</b> and you allocate the stock when it comes in.</p>}
        </section>
        <section className="grid gap-3 sm:grid-cols-2">
          <h3 className="text-sm font-semibold sm:col-span-2">Customer & delivery</h3>
          <div className="grid gap-3 sm:col-span-2 sm:grid-cols-3">
            <Input aria-label="Name" placeholder="Name" value={d.customer.name} onChange={(e) => set({ customer: { ...d.customer, name: e.target.value } })} />
            <Input aria-label="Mobile" placeholder="Mobile (01XXXXXXXXX)" value={d.customer.phone} onChange={(e) => set({ customer: { ...d.customer, phone: e.target.value } })} />
            <Input aria-label="Alternative number" placeholder="Alternative number (optional)" value={d.customer.alt_phone} onChange={(e) => set({ customer: { ...d.customer, alt_phone: e.target.value } })} />
          </div>
          <Textarea aria-label="Address" placeholder="Address" className="min-h-[60px] sm:col-span-2" value={d.shipping.address} onChange={(e) => set({ shipping: { ...d.shipping, address: e.target.value } })} />
          <Input aria-label="Area / thana" placeholder="Area / thana" value={d.shipping.area} onChange={(e) => set({ shipping: { ...d.shipping, area: e.target.value } })} />
          <Select aria-label="District" className={d.shipping.district ? '' : 'text-ink-faint'} value={d.shipping.district} onChange={(e) => set({ shipping: { ...d.shipping, district: e.target.value } })}>
            <option value="">District</option>{districts.data?.districts.map((x) => <option key={x} className="text-ink">{x}</option>)}</Select>
          <Input aria-label="Note for the order" placeholder="Note for the order" className="sm:col-span-2" value={d.customer_note} onChange={(e) => set({ customer_note: e.target.value })} />
          <div className="pt-1 sm:col-span-2"><Toggle checked={d.billing_same} onChange={(v) => set({ billing_same: v })} label="Billing address same as delivery" /></div>
          {!d.billing_same && (
            <>
              <h3 className="pt-2 text-sm font-semibold sm:col-span-2">Billing address</h3>
              <Input aria-label="Billing name" placeholder="Name or company (blank: the customer's name)" value={d.billing.name} onChange={(e) => setBill({ name: e.target.value })} />
              <Input aria-label="Billing mobile" placeholder="Mobile (optional)" value={d.billing.phone} onChange={(e) => setBill({ phone: e.target.value })} />
              <Textarea aria-label="Billing address" placeholder="Billing address" className="min-h-[60px] sm:col-span-2" value={d.billing.address} onChange={(e) => setBill({ address: e.target.value })} />
              <Input aria-label="Billing area / thana" placeholder="Area / thana" value={d.billing.area} onChange={(e) => setBill({ area: e.target.value })} />
              <Select aria-label="Billing district" className={d.billing.district ? '' : 'text-ink-faint'} value={d.billing.district} onChange={(e) => setBill({ district: e.target.value })}>
                <option value="">District</option>{districts.data?.districts.map((x) => <option key={x} className="text-ink">{x}</option>)}</Select>
            </>
          )}
        </section>
      </div>
      <aside className="space-y-3 rounded-xl border border-line bg-white p-4 shadow-sm lg:sticky lg:top-4 lg:h-fit">
        {!hideSource && <Select aria-label="Where did it come from?" title="Where did it come from?" value={d.source} onChange={(e) => set({ source: e.target.value })}>
          {ORDER_SOURCES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>}
        <KindSwitch items={d.items} preOrder={d.order_type === 'pre_order'} autoPreOrder={!d.order_type && quote?.order_type === 'pre_order'}
          onChange={(pre) => set({ order_type: pre ? 'pre_order' : '' })} />
        <div className="grid grid-cols-2 gap-2">
          <Input aria-label="Delivery charge" type="number" min={0} placeholder={quote ? `Delivery ${quote.shipping_total}` : 'Delivery (auto)'} value={d.shipping_override} onChange={(e) => set({ shipping_override: e.target.value })} />
          <Input aria-label="Discount" type="number" min={0} placeholder="Discount" value={d.discount} onChange={(e) => set({ discount: e.target.value })} />
        </div>
        <DeliveryPresets zones={zones.data?.zones ?? []} value={d.shipping_override} onPick={(v) => set({ shipping_override: v })} />
        <div className="grid grid-cols-[1fr_7.5rem] gap-2">
          <Input aria-label="Advance received" type="number" min={0} placeholder="Advance received" value={d.advance.amount} onChange={(e) => set({ advance: { ...d.advance, amount: e.target.value } })} />
          <Select aria-label="Advance received by" title="Advance received by" value={d.advance.method} onChange={(e) => set({ advance: { ...d.advance, method: e.target.value } })}>
            {[['bkash', 'bKash'], ['nagad', 'Nagad'], ['bank', 'Bank'], ['cash', 'Cash']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
        </div>
        {Number(d.advance.amount) > 0 && <Input aria-label="Transaction ID" placeholder="Transaction ID" value={d.advance.reference} onChange={(e) => set({ advance: { ...d.advance, reference: e.target.value } })} />}
        <dl className="space-y-1 border-t border-line pt-3 text-sm">
          <div className="flex justify-between"><dt>Subtotal</dt><dd className="tabular-nums">{taka(quote?.subtotal)}</dd></div>
          <div className="flex justify-between"><dt>Delivery {deliveryNote && <span className="text-ink-mute">({deliveryNote})</span>}</dt><dd className="tabular-nums">{taka(quote?.shipping_total)}</dd></div>
          {!!quote?.discount_total && <div className="flex justify-between"><dt>Discount</dt><dd className="tabular-nums">−{taka(quote.discount_total)}</dd></div>}
          <div className="flex justify-between text-base font-semibold"><dt>Total</dt><dd className="tabular-nums">{taka(quote?.total)}</dd></div>
          {quote && Number(d.advance.amount) > 0 && <div className="flex justify-between text-ink-mute"><dt>To collect</dt><dd className="tabular-nums">{taka(quote.total - Number(d.advance.amount))}</dd></div>}
        </dl>
        <Toggle checked={d.status === 'confirmed'} onChange={(v) => set({ status: v ? 'confirmed' : 'pending' })} label="Already confirmed with the customer" />
        <ErrorNote error={error ?? quoteErr} />
        <Button variant="primary" className="w-full" loading={busy} disabled={!d.items.length || !d.customer.phone || !d.shipping.district || (!d.billing_same && (d.billing.address.trim().length < 3 || !d.billing.district))} onClick={onSubmit}>{submitLabel}</Button>
      </aside>
    </div>
  );
}

export const draftToBody = (d: OrderDraft) => ({
  status: d.status, source: d.source, order_type: d.order_type || undefined,
  customer: { name: d.customer.name, phone: d.customer.phone, alt_phone: d.customer.alt_phone.trim() || null },
  shipping: { address: d.shipping.address, area: d.shipping.area || null, district: d.shipping.district }, customer_note: d.customer_note || null,
  billing: d.billing_same ? null : { name: d.billing.name || null, phone: d.billing.phone || null, address: d.billing.address, area: d.billing.area || null, district: d.billing.district },
  items: d.items.map((i) => ({ variant_id: i.variant_id, quantity: i.quantity, unit_price: i.unit_price, title: i.title || undefined })),
  shipping_total: d.shipping_override ? Number(d.shipping_override) : undefined, discount_total: d.discount ? Number(d.discount) : undefined,
  advance: Number(d.advance.amount) > 0 ? { amount: Number(d.advance.amount), method: d.advance.method, reference: d.advance.reference || null } : null,
});

// Kind: [ the kind the items make ] / [ Pre-order ]. The left side names itself from the items (ready-stock products:
// Ready stock; custom items: Custom; both: Mixed); the right side makes it a pre-order. The chosen side is green.
const KIND_NAME = { ready_stock: 'Ready stock', custom: 'Custom', mixed: 'Mixed' } as const;
function KindSwitch({ items, preOrder, autoPreOrder, onChange }: {
  items: { variant_id: string | null }[]; preOrder: boolean; autoPreOrder: boolean; onChange: (pre: boolean) => void;
}) {
  const custom = items.some((i) => !i.variant_id), ready = items.some((i) => i.variant_id);
  const kind = custom && ready ? 'mixed' : custom ? 'custom' : ready ? 'ready_stock' : null;
  const pre = preOrder || autoPreOrder;
  const side = (on: boolean) => clsx('flex-1 rounded-md px-3 text-sm transition', on ? 'bg-brand-lime font-semibold text-brand-limeFg shadow-sm' : 'text-ink-soft hover:bg-slate-100 hover:text-ink');
  return (
    <Field label={<span className="sr-only">Kind</span>} hint={autoPreOrder ? 'A made-to-order product makes it a pre-order' : kind === 'mixed' ? 'Ready-stock items and custom pieces in one order' : 'Set from the items you add'}>
      <span role="group" aria-label="Kind" className="flex h-[38px] items-stretch gap-0.5 rounded-lg border border-line bg-white p-0.5">
        <button type="button" aria-pressed={!pre} className={side(!pre)} onClick={() => onChange(false)}>{kind ? KIND_NAME[kind] : 'Automatic'}</button>
        <span className="my-1 w-px shrink-0 bg-slate-300" aria-hidden />
        <button type="button" aria-pressed={pre} className={side(pre)} onClick={() => onChange(!preOrder)} disabled={autoPreOrder}>Pre-order</button>
      </span>
    </Field>
  );
}

// One-tap delivery charges, one button per zone (its button label from Settings → Delivery charges, else its name).
// None selected: charged automatically by the district's zone. Tapping the selected one goes back to that.
function DeliveryPresets({ zones, value, onPick }: {
  zones: { id: string; name: string; base_fee: number | string; button_label?: string }[]; value: string; onPick: (v: string) => void;
}) {
  if (!zones.length) return null;
  return (
    <div role="group" aria-label="Delivery charge presets" className="-mt-1 grid gap-1.5" style={{ gridTemplateColumns: `repeat(${Math.min(zones.length, 3)}, minmax(0, 1fr))` }}>
      {zones.map((z) => {
        const fee = String(Number(z.base_fee));
        const on = value === fee;
        return (
          <button key={z.id} type="button" aria-pressed={on} title={`${z.name}: ${taka(fee)}`} onClick={() => onPick(on ? '' : fee)}
            className={clsx('flex flex-col items-center rounded-lg border px-1 py-1.5 leading-tight transition',
              on ? 'border-brand bg-brand-lime text-brand-limeFg shadow-sm' : 'border-line bg-white text-ink-soft hover:border-slate-300 hover:text-ink')}>
            <span className="truncate text-[11px] font-bold tracking-wide">{z.button_label || z.name.toUpperCase()}</span>
            <span className={clsx('text-xs tabular-nums', on ? 'font-semibold' : 'text-ink-mute')}>{taka(fee)}</span>
          </button>
        );
      })}
    </div>
  );
}
