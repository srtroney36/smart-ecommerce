// Taking an order by hand (phone, chat, the counter): customer, address, items, a live total, an optional advance.
// Used by New order and by the inbox's "Create order" from a chat.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ProductPicker } from '../../components/ProductPicker.tsx';
import { Button, ErrorNote, Field, Input, Select, Textarea, Toggle } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { taka } from '../../lib/format.ts';

export type Line = { variant_id: string | null; title: string; variant_title: string | null; quantity: number; unit_price: number; available: number | null };
export type OrderDraft = {
  customer: { name: string; phone: string }; shipping: { address: string; area: string; district: string }; items: Line[];
  source: string; status: 'pending' | 'confirmed'; order_type: '' | 'ready_stock' | 'pre_order' | 'custom'; customer_note: string;
  shipping_override: string; discount: string; advance: { amount: string; method: string; reference: string }; allow_oversell: boolean;
};
export const emptyDraft = (): OrderDraft => ({
  customer: { name: '', phone: '' }, shipping: { address: '', area: '', district: '' }, items: [], source: 'phone', status: 'confirmed', order_type: '',
  customer_note: '', shipping_override: '', discount: '', advance: { amount: '', method: 'bkash', reference: '' }, allow_oversell: false,
});

export function OrderForm({ draft, setDraft, submitLabel, onSubmit, busy, error, hideSource }: {
  draft: OrderDraft; setDraft: (d: OrderDraft) => void; submitLabel: string; onSubmit: () => void; busy?: boolean; error?: unknown; hideSource?: boolean;
}) {
  const districts = useQuery({ queryKey: ['districts'], queryFn: () => api<{ districts: string[] }>('/store/districts'), staleTime: Infinity });
  const [quote, setQuote] = useState<{ subtotal: number; shipping_total: number; discount_total: number; total: number; zone: string | null } | null>(null);
  const [quoteErr, setQuoteErr] = useState<unknown>(null);
  const d = draft;
  const set = (patch: Partial<OrderDraft>) => setDraft({ ...d, ...patch });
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
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
      <div className="space-y-5">
        <section className="space-y-3">
          <h3 className="text-sm font-semibold">Items</h3>
          <ProductPicker onPick={(v) => set({ items: [...d.items, { variant_id: v.variant_id, title: v.title, variant_title: v.variant_title, quantity: 1, unit_price: v.price, available: v.available }] })} />
          {d.items.map((i, k) => (
            <div key={k} className="flex flex-wrap items-center gap-2 rounded-lg border border-line p-2">
              <span className="min-w-[10rem] flex-1 text-sm">{i.variant_id ? <>{i.title}{i.variant_title && <span className="text-ink-mute"> · {i.variant_title}</span>}</> :
                <Input value={i.title} placeholder="Custom item" onChange={(e) => set({ items: d.items.map((x, j) => (j === k ? { ...x, title: e.target.value } : x)) })} />}
                {i.available !== null && <span className={`block text-xs ${i.quantity > i.available ? 'text-red-600' : 'text-ink-mute'}`}>{i.available} left</span>}</span>
              <Input type="number" min={1} className="w-20" value={i.quantity} onChange={(e) => set({ items: d.items.map((x, j) => (j === k ? { ...x, quantity: Math.max(1, Number(e.target.value)) } : x)) })} aria-label="Quantity" />
              <Input type="number" min={0} className="w-28" value={i.unit_price} onChange={(e) => set({ items: d.items.map((x, j) => (j === k ? { ...x, unit_price: Number(e.target.value) } : x)) })} aria-label="Unit price" />
              <button type="button" className="px-2 text-ink-mute hover:text-red-600" onClick={() => set({ items: d.items.filter((_, j) => j !== k) })} aria-label="Remove">✕</button>
            </div>
          ))}
          <Button size="sm" type="button" onClick={() => set({ items: [...d.items, { variant_id: null, title: '', variant_title: null, quantity: 1, unit_price: 0, available: null }] })}>+ Custom item</Button>
          {short && <Toggle checked={d.allow_oversell} onChange={(v) => set({ allow_oversell: v })} label="Take it anyway (backorder)" hint="Some items have less stock than ordered." />}
        </section>
        <section className="grid gap-3 sm:grid-cols-2">
          <h3 className="text-sm font-semibold sm:col-span-2">Customer & delivery</h3>
          <Field label="Name"><Input value={d.customer.name} onChange={(e) => set({ customer: { ...d.customer, name: e.target.value } })} /></Field>
          <Field label="Mobile"><Input value={d.customer.phone} placeholder="01XXXXXXXXX" onChange={(e) => set({ customer: { ...d.customer, phone: e.target.value } })} /></Field>
          <Field label="Address" className="sm:col-span-2"><Textarea className="min-h-[60px]" value={d.shipping.address} onChange={(e) => set({ shipping: { ...d.shipping, address: e.target.value } })} /></Field>
          <Field label="Area / thana"><Input value={d.shipping.area} onChange={(e) => set({ shipping: { ...d.shipping, area: e.target.value } })} /></Field>
          <Field label="District"><Select value={d.shipping.district} onChange={(e) => set({ shipping: { ...d.shipping, district: e.target.value } })}><option value="">Choose…</option>{districts.data?.districts.map((x) => <option key={x}>{x}</option>)}</Select></Field>
          <Field label="Note for the order" className="sm:col-span-2"><Input value={d.customer_note} onChange={(e) => set({ customer_note: e.target.value })} /></Field>
        </section>
      </div>
      <aside className="space-y-3 rounded-xl border border-line bg-white p-4 shadow-sm lg:sticky lg:top-4 lg:h-fit">
        {!hideSource && <Field label="Where did it come from?"><Select value={d.source} onChange={(e) => set({ source: e.target.value })}>
          {['phone', 'messenger', 'facebook', 'instagram', 'whatsapp', 'walk_in', 'other'].map((s) => <option key={s} value={s}>{s.replace('_', '-')}</option>)}</Select></Field>}
        <Field label="Kind"><Select value={d.order_type} onChange={(e) => set({ order_type: e.target.value as OrderDraft['order_type'] })}>
          <option value="">Automatic</option><option value="ready_stock">Ready stock</option><option value="pre_order">Pre-order (made after ordering)</option><option value="custom">Custom</option></Select></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Delivery charge"><Input type="number" min={0} placeholder={quote ? String(quote.shipping_total) : 'auto'} value={d.shipping_override} onChange={(e) => set({ shipping_override: e.target.value })} /></Field>
          <Field label="Discount"><Input type="number" min={0} placeholder="0" value={d.discount} onChange={(e) => set({ discount: e.target.value })} /></Field>
        </div>
        <div className="grid grid-cols-[1fr_90px] gap-2">
          <Field label="Advance received"><Input type="number" min={0} placeholder="0" value={d.advance.amount} onChange={(e) => set({ advance: { ...d.advance, amount: e.target.value } })} /></Field>
          <Field label="by"><Select value={d.advance.method} onChange={(e) => set({ advance: { ...d.advance, method: e.target.value } })}>{['bkash', 'nagad', 'bank', 'cash'].map((m) => <option key={m}>{m}</option>)}</Select></Field>
        </div>
        {Number(d.advance.amount) > 0 && <Field label="Transaction ID"><Input value={d.advance.reference} onChange={(e) => set({ advance: { ...d.advance, reference: e.target.value } })} /></Field>}
        <dl className="space-y-1 border-t border-line pt-3 text-sm">
          <div className="flex justify-between"><dt>Subtotal</dt><dd className="tabular-nums">{taka(quote?.subtotal)}</dd></div>
          <div className="flex justify-between"><dt>Delivery {quote?.zone && <span className="text-ink-mute">({quote.zone})</span>}</dt><dd className="tabular-nums">{taka(quote?.shipping_total)}</dd></div>
          {!!quote?.discount_total && <div className="flex justify-between"><dt>Discount</dt><dd className="tabular-nums">−{taka(quote.discount_total)}</dd></div>}
          <div className="flex justify-between text-base font-semibold"><dt>Total</dt><dd className="tabular-nums">{taka(quote?.total)}</dd></div>
          {quote && Number(d.advance.amount) > 0 && <div className="flex justify-between text-ink-mute"><dt>To collect</dt><dd className="tabular-nums">{taka(quote.total - Number(d.advance.amount))}</dd></div>}
        </dl>
        <Toggle checked={d.status === 'confirmed'} onChange={(v) => set({ status: v ? 'confirmed' : 'pending' })} label="Already confirmed with the customer" />
        <ErrorNote error={error ?? quoteErr} />
        <Button variant="primary" className="w-full" loading={busy} disabled={!d.items.length || !d.customer.phone || !d.shipping.district || (short && !d.allow_oversell)} onClick={onSubmit}>{submitLabel}</Button>
      </aside>
    </div>
  );
}

export const draftToBody = (d: OrderDraft) => ({
  status: d.status, source: d.source, order_type: d.order_type || undefined, customer: d.customer,
  shipping: { address: d.shipping.address, area: d.shipping.area || null, district: d.shipping.district }, customer_note: d.customer_note || null,
  items: d.items.map((i) => ({ variant_id: i.variant_id, quantity: i.quantity, unit_price: i.unit_price, title: i.title || undefined })),
  shipping_total: d.shipping_override ? Number(d.shipping_override) : undefined, discount_total: d.discount ? Number(d.discount) : undefined,
  advance: Number(d.advance.amount) > 0 ? { amount: Number(d.advance.amount), method: d.advance.method, reference: d.advance.reference || null } : null,
  allow_oversell: d.allow_oversell,
});
