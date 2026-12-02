// Taking an order by hand (phone, chat, the counter): customer, address, items, a live total, an optional advance.
// Used by New order, by the inbox's "Create order" from a chat, and (mode 'edit') by Edit order: there the advance and
// "already confirmed" give way to what's been paid, and once it's packed the items and charges are locked, saying why.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ProductPicker } from '../../components/ProductPicker.tsx';
import { Button, ErrorNote, Field, Input, Select, Textarea, Toggle, clsx } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { label, taka } from '../../lib/format.ts';
import { PasteBar } from './PasteFill.tsx';

export type Line = { variant_id: string | null; title: string; variant_title: string | null; quantity: number; unit_price: number; available: number | null; thumbnail?: string | null };
export type OrderDraft = {
  customer: { name: string; phone: string; alt_phone: string }; shipping: { address: string; area: string; district: string }; items: Line[];
  source: string; status: 'pending' | 'confirmed'; order_type: '' | 'pre_order'; customer_note: string; // order_type '': automatic from the items
  shipping_override: string; discount: string; advance: { amount: string; method: string; reference: string };
  // Billing: the delivery address unless switched off, then its own name, mobile and address.
  billing_same: boolean; billing: { name: string; phone: string; address: string; area: string; district: string };
  // When they want it: '' as usual, early, later (optionally not before a day), on a set day.
  delivery_timing: '' | 'early' | 'later' | 'on_date'; delivery_date: string;
};
export const emptyDraft = (): OrderDraft => ({
  customer: { name: '', phone: '', alt_phone: '' }, shipping: { address: '', area: '', district: '' }, items: [], source: 'facebook', status: 'confirmed', order_type: '',
  customer_note: '', shipping_override: '', discount: '', advance: { amount: '', method: 'bkash', reference: '' },
  billing_same: true, billing: { name: '', phone: '', address: '', area: '', district: '' },
  delivery_timing: '', delivery_date: '',
});

// Where a hand-taken order came from (Messenger chats arrive through the inbox, so it isn't offered here).
const ORDER_SOURCES: [string, string][] = [['facebook', 'Facebook'], ['instagram', 'Instagram'], ['whatsapp', 'WhatsApp'], ['tiktok', 'TikTok'],
  ['phone', 'Phone'], ['walk_in', 'Walk-in'], ['other', 'Other']];

// layout 'split': the New order / Edit order windows (compact, the money column beside the rest); 'page': flows down the page.
export function OrderForm({ draft, setDraft, submitLabel, onSubmit, busy, error, hideSource, layout = 'page', mode = 'new', itemsLock, paid = 0, canSubmit = true, correction = false, paste = false }: {
  draft: OrderDraft; setDraft: (d: OrderDraft) => void; submitLabel: string; onSubmit: () => void; busy?: boolean; error?: unknown; hideSource?: boolean; layout?: 'page' | 'split';
  paste?: boolean; // the Paste to fill strip (a confirmation message or screenshot fills the form)
  mode?: 'new' | 'edit'; itemsLock?: string | null; paid?: number; canSubmit?: boolean;
  correction?: boolean; // a delivered order: changing the items corrects the record
}) {
  const split = layout === 'split';
  const edit = mode === 'edit';
  const locked = !!itemsLock;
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
  const setItem = (k: number, patch: Partial<Line>) => set({ items: d.items.map((x, j) => (j === k ? { ...x, ...patch } : x)) });
  const addCustom = () => set({ items: [...d.items, { variant_id: null, title: '', variant_title: null, quantity: 1, unit_price: 0, available: null }] });
  const h3 = 'text-[11px] font-semibold uppercase tracking-wider text-ink-mute';
  // split: the windows (New order, Edit order): compact, the money column beside, one scroll for the whole form.
  const box = clsx('rounded-xl border border-line bg-white shadow-sm', split ? 'p-3' : 'p-4');
  return (
    <div className={clsx('grid', split ? 'gap-3 md:grid-cols-[1fr_17.5rem] md:items-start [&_input:not([type=checkbox]):not([type=radio])]:!py-1.5 [&_select]:!py-1.5 [&_textarea]:!py-1.5'
      : 'gap-4 lg:grid-cols-[1fr_340px]')}>
      <div className={clsx(split ? 'min-w-0 space-y-3' : 'space-y-4')}>
        {paste && !edit && <PasteBar draft={d} setDraft={setDraft} />}
        <section className={clsx(box, split ? 'space-y-2' : 'space-y-3')}>
          <div className="flex items-center justify-between gap-2">
            <h3 className={h3}>Items</h3>
            {!locked && <button type="button" onClick={addCustom} className="rounded-md px-1.5 py-0.5 text-xs font-medium text-brand hover:bg-brand-soft/50">+ Custom item</button>}
          </div>
          {locked && <p className="flex items-start gap-2 rounded-lg bg-slate-100 px-3 py-2 text-xs text-ink-soft"><LockIcon />{itemsLock}</p>}
          {correction && !locked && <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-900"><b>Delivered:</b> changing the items here corrects the order to what was really sent. The stock
            moves to match (what's listed now goes back on the shelf, what you put instead comes off it), and payments stay as recorded. For goods coming back, use <b>Return or exchange</b>.</p>}
          {!locked && <ProductPicker onPick={(v) => set({ items: [...d.items, { variant_id: v.variant_id, title: v.title, variant_title: v.variant_title, quantity: 1, unit_price: v.price, available: v.available, thumbnail: v.thumbnail }] })}
            onPickCustom={(c) => set({ items: [...d.items, { variant_id: null, title: c.title, variant_title: null, quantity: 1, unit_price: c.price, available: null, thumbnail: c.image_url }] })} />}
          {!d.items.length && !split && <p className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-sm text-ink-mute">Search a product above, or add a custom item.</p>}
          {d.items.map((i, k) => (
            <div key={k} className={clsx('flex items-center gap-2.5 rounded-lg border border-line bg-slate-50/40', split ? 'p-1.5' : 'flex-wrap p-2')}>
              {i.variant_id ? (i.thumbnail ? <img src={i.thumbnail} alt="" className={clsx('shrink-0 rounded-lg object-cover', split ? 'h-9 w-9' : 'h-10 w-10')} /> : <span className={clsx('shrink-0 rounded-lg bg-slate-100', split ? 'h-9 w-9' : 'h-10 w-10')} />)
                : <span className={clsx('flex shrink-0 items-center justify-center rounded-lg bg-purple-50 text-sm text-purple-500', split ? 'h-9 w-9' : 'h-10 w-10')} aria-hidden>✂</span>}
              <span className="min-w-0 flex-1 text-sm">{i.variant_id || locked ? <span className="block truncate" title={`${i.title}${i.variant_title ? ` · ${i.variant_title}` : ''}`}>{i.title}{i.variant_title && <span className="text-ink-mute"> · {i.variant_title}</span>}</span> :
                <Input value={i.title} placeholder="Custom item" onChange={(e) => setItem(k, { title: e.target.value })} />}
                {i.available !== null && !locked && <span className={`block text-xs ${i.quantity > i.available ? 'text-red-600' : 'text-ink-mute'}`}>{i.available} left</span>}</span>
              {locked ? <span className="shrink-0 text-sm tabular-nums">{i.quantity} × {taka(i.unit_price)}</span> : <>
              <label className="flex shrink-0 items-center gap-1 text-xs text-ink-mute" title="Quantity">×<span className="w-14"><Input type="number" min={1} value={i.quantity} onChange={(e) => setItem(k, { quantity: Math.max(1, Number(e.target.value)) })} aria-label="Quantity" /></span></label>
              <label className="flex shrink-0 items-center gap-1 text-xs text-ink-mute" title="Unit price">৳<span className={split ? 'w-20' : 'w-24'}><Input type="number" min={0} value={i.unit_price} onChange={(e) => setItem(k, { unit_price: Number(e.target.value) })} aria-label="Unit price" /></span></label>
              <button type="button" className="px-1.5 text-ink-mute hover:text-red-600" onClick={() => set({ items: d.items.filter((_, j) => j !== k) })} aria-label="Remove">✕</button></>}
            </div>
          ))}
          {short && !locked && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">◇ Some items have less stock than ordered. {edit
            ? <>Saving takes them <b>unallocated</b>: the order waits in <b>To confirm</b> until you allocate the stock.</>
            : <>The order is taken <b>unallocated</b>: it waits in <b>To confirm</b> and you allocate the stock when it comes in.</>}</p>}
        </section>
        <section className={clsx(box, 'grid sm:grid-cols-2', split ? 'gap-2' : 'gap-3')}>
          <h3 className={clsx(h3, 'sm:col-span-2')}>Customer & delivery</h3>
          <Input aria-label="Name" placeholder="Name" value={d.customer.name} onChange={(e) => set({ customer: { ...d.customer, name: e.target.value } })} />
          <Input aria-label="Mobile" placeholder="Mobile (01XXXXXXXXX)" value={d.customer.phone} onChange={(e) => set({ customer: { ...d.customer, phone: e.target.value } })} />
          <Textarea aria-label="Address" placeholder="Address" rows={2} className={clsx('sm:col-span-2', split ? '!min-h-[52px]' : 'min-h-[60px]')} value={d.shipping.address} onChange={(e) => set({ shipping: { ...d.shipping, address: e.target.value } })} />
          <Input aria-label="Area / thana" placeholder="Area / thana" value={d.shipping.area} onChange={(e) => set({ shipping: { ...d.shipping, area: e.target.value } })} />
          <Select aria-label="District" className={d.shipping.district ? '' : 'text-ink-faint'} value={d.shipping.district} onChange={(e) => set({ shipping: { ...d.shipping, district: e.target.value } })}>
            <option value="">District</option>{districts.data?.districts.map((x) => <option key={x} className="text-ink">{x}</option>)}</Select>
          <Input aria-label="Alternative number" placeholder="Alternative number (optional)" value={d.customer.alt_phone} onChange={(e) => set({ customer: { ...d.customer, alt_phone: e.target.value } })} />
          <Input aria-label="Note for the order" placeholder="Note for the order" value={d.customer_note} onChange={(e) => set({ customer_note: e.target.value })} />
          <div className="sm:col-span-2"><Toggle checked={d.billing_same} onChange={(v) => set({ billing_same: v })} label={<span className={split ? 'text-[13px]' : undefined}>Billing address same as delivery</span>} /></div>
          {!d.billing_same && (
            <>
              <h3 className={clsx(h3, 'pt-1 sm:col-span-2')}>Billing address</h3>
              <Input aria-label="Billing name" placeholder="Name or company (blank: the customer's name)" value={d.billing.name} onChange={(e) => setBill({ name: e.target.value })} />
              <Input aria-label="Billing mobile" placeholder="Mobile (optional)" value={d.billing.phone} onChange={(e) => setBill({ phone: e.target.value })} />
              <Textarea aria-label="Billing address" placeholder="Billing address" rows={2} className={clsx('sm:col-span-2', split ? '!min-h-[52px]' : 'min-h-[60px]')} value={d.billing.address} onChange={(e) => setBill({ address: e.target.value })} />
              <Input aria-label="Billing area / thana" placeholder="Area / thana" value={d.billing.area} onChange={(e) => setBill({ area: e.target.value })} />
              <Select aria-label="Billing district" className={d.billing.district ? '' : 'text-ink-faint'} value={d.billing.district} onChange={(e) => setBill({ district: e.target.value })}>
                <option value="">District</option>{districts.data?.districts.map((x) => <option key={x} className="text-ink">{x}</option>)}</Select>
            </>
          )}
        </section>
      </div>
      <aside className={clsx(box, split ? 'space-y-2.5 md:sticky md:top-0' : 'space-y-3 lg:sticky lg:top-4 lg:h-fit')}>
        <div className="flex items-center gap-2">
          <h3 className={clsx(h3, 'flex-1')}>Order</h3>
          {!hideSource && <span className={split ? 'w-32' : 'w-40'}><Select aria-label="Where did it come from?" title="Where did it come from?" value={d.source} onChange={(e) => set({ source: e.target.value })}>
            {!ORDER_SOURCES.some(([v]) => v === d.source) && <option value={d.source}>{label(d.source)}</option>}
            {ORDER_SOURCES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></span>}
        </div>
        <fieldset disabled={locked} className={clsx('min-w-0 disabled:opacity-50 disabled:grayscale', split ? 'space-y-2.5' : 'space-y-3')} title={itemsLock ?? undefined}>
        <fieldset disabled={correction} className="min-w-0 disabled:opacity-50" title={correction ? 'The kind can\'t change once it\'s delivered' : undefined}>
        <KindSwitch items={d.items} preOrder={d.order_type === 'pre_order'} autoPreOrder={!d.order_type && quote?.order_type === 'pre_order'} compact={split}
          onChange={(pre) => set({ order_type: pre ? 'pre_order' : '' })} />
        </fieldset>
        {/* Placeholders say what they are; once there's a number, a small caption under it does. */}
        <div className="grid grid-cols-2 gap-2">
          <span><Input aria-label="Delivery charge" type="number" min={0} placeholder={quote ? `Delivery ${quote.shipping_total}` : 'Delivery'} title="Delivery charge (blank: by the district)" value={d.shipping_override} onChange={(e) => set({ shipping_override: e.target.value })} />
            {d.shipping_override !== '' && <span className="mt-0.5 block text-xs text-ink-mute">Delivery charge</span>}</span>
          <span><Input aria-label="Discount" type="number" min={0} placeholder="Discount" value={d.discount} onChange={(e) => set({ discount: e.target.value })} />
            {d.discount !== '' && <span className="mt-0.5 block text-xs text-ink-mute">Discount</span>}</span>
        </div>
        <DeliveryPresets zones={zones.data?.zones ?? []} value={d.shipping_override} onPick={(v) => set({ shipping_override: v })} />
        </fieldset>
        <WhenSwitch timing={d.delivery_timing} date={d.delivery_date} onChange={(delivery_timing, delivery_date) => set({ delivery_timing, delivery_date })} />
        {!edit && <><div className="grid grid-cols-[1fr_6.5rem] gap-2">
          <Input aria-label="Advance received" title="Advance received" type="number" min={0} placeholder={split ? 'Advance' : 'Advance received'} value={d.advance.amount} onChange={(e) => set({ advance: { ...d.advance, amount: e.target.value } })} />
          <Select aria-label="Advance received by" title="Advance received by" value={d.advance.method} onChange={(e) => set({ advance: { ...d.advance, method: e.target.value } })}>
            {[['bkash', 'bKash'], ['nagad', 'Nagad'], ['bank', 'Bank'], ['cash', 'Cash']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
        </div>
        {Number(d.advance.amount) > 0 && <Input aria-label="Transaction ID" placeholder="Transaction ID" value={d.advance.reference} onChange={(e) => set({ advance: { ...d.advance, reference: e.target.value } })} />}</>}
        <dl className={clsx('space-y-1 border-t border-line text-sm', split ? 'pt-2.5' : 'pt-3')}>
          <div className="flex justify-between"><dt>Subtotal</dt><dd className="tabular-nums">{taka(quote?.subtotal)}</dd></div>
          <div className="flex justify-between"><dt>Delivery {deliveryNote && <span className="text-ink-mute">({deliveryNote})</span>}</dt><dd className="tabular-nums">{taka(quote?.shipping_total)}</dd></div>
          {!!quote?.discount_total && <div className="flex justify-between"><dt>Discount</dt><dd className="tabular-nums">−{taka(quote.discount_total)}</dd></div>}
          <div className="flex justify-between text-base font-semibold"><dt>Total</dt><dd className="tabular-nums">{taka(quote?.total)}</dd></div>
          {!edit && quote && Number(d.advance.amount) > 0 && <div className="flex justify-between text-ink-mute"><dt>To collect</dt><dd className="tabular-nums">{taka(quote.total - Number(d.advance.amount))}</dd></div>}
          {edit && paid > 0 && <div className="flex justify-between text-ink-mute"><dt>Paid so far</dt><dd className="tabular-nums">−{taka(paid)}</dd></div>}
          {edit && quote && <div className="flex justify-between text-ink-mute"><dt>To collect</dt><dd className="tabular-nums">{taka(Math.max(0, quote.total - paid))}</dd></div>}
        </dl>
        {edit && quote && paid > quote.total && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">They've paid {taka(paid)}, {taka(paid - quote.total)} more than the new total. Refund the difference from Payments after saving.</p>}
        {!edit && <Toggle checked={d.status === 'confirmed'} onChange={(v) => set({ status: v ? 'confirmed' : 'pending' })} label={<span className={split ? 'text-[13px]' : undefined}>Already confirmed with the customer</span>} />}
        <ErrorNote error={error ?? quoteErr} />
        <Button variant="primary" className="w-full" loading={busy} disabled={!canSubmit || !d.items.length || !d.customer.phone || (d.delivery_timing === 'on_date' && !d.delivery_date) || !d.shipping.district || (!d.billing_same && (d.billing.address.trim().length < 3 || !d.billing.district))} onClick={onSubmit}>{submitLabel}</Button>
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
  ...timingBody(d),
});
const timingBody = (d: OrderDraft) => ({ delivery_timing: d.delivery_timing || null, delivery_date: d.delivery_timing && d.delivery_timing !== 'early' ? d.delivery_date || null : null });

// Kind: [ the kind the items make ] / [ Pre-order ]. The left side names itself from the items (ready-stock products:
// Ready stock; custom items: Custom; both: Mixed); the right side makes it a pre-order. The chosen side is green.
const KIND_NAME = { ready_stock: 'Ready stock', custom: 'Custom', mixed: 'Mixed' } as const;
function KindSwitch({ items, preOrder, autoPreOrder, onChange, compact }: {
  items: { variant_id: string | null }[]; preOrder: boolean; autoPreOrder: boolean; onChange: (pre: boolean) => void; compact?: boolean;
}) {
  const custom = items.some((i) => !i.variant_id), ready = items.some((i) => i.variant_id);
  const kind = custom && ready ? 'mixed' : custom ? 'custom' : ready ? 'ready_stock' : null;
  const pre = preOrder || autoPreOrder;
  const side = (on: boolean) => clsx('flex-1 rounded-md px-3 text-sm transition', on ? 'bg-brand-lime font-semibold text-brand-limeFg shadow-sm' : 'text-ink-soft hover:bg-slate-100 hover:text-ink');
  return (
    <Field label={<span className="sr-only">Kind</span>} hint={autoPreOrder ? 'A made-to-order product makes it a pre-order' : kind === 'mixed' ? 'Ready-stock items and custom pieces in one order' : compact ? undefined : 'Set from the items you add'}>
      <span role="group" aria-label="Kind" title="Set from the items you add" className={clsx('flex items-stretch gap-0.5 rounded-lg border border-line bg-white p-0.5', compact ? 'h-[34px]' : 'h-[38px]')}>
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

const LockIcon = () => (
  <svg viewBox="0 0 20 20" className="mt-px h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><rect x="4" y="9" width="12" height="8" rx="1.5" /><path d="M7 9V6.5a3 3 0 0 1 6 0V9" /></svg>
);

// An order, as the form edits it.
type EditableOrder = {
  source: string; order_type: string; status: string; customer_name: string; customer_phone: string; customer_alt_phone: string | null;
  shipping_address: string; shipping_area: string | null; shipping_district: string; customer_note: string | null;
  shipping_total: number | string; discount_total: number | string; billing_same_as_shipping: boolean;
  billing_name: string | null; billing_phone: string | null; billing_address: string | null; billing_area: string | null; billing_district: string | null;
  delivery_timing?: string | null; delivery_date?: string | null;
  items: { variant_id: string | null; title: string; variant_title: string | null; quantity: number; unit_price: number | string; thumbnail: string | null;
    allocated: boolean; stock_on_hand: number | null; stock_reserved: number | null }[];
};
export const orderToDraft = (o: EditableOrder): OrderDraft => {
  const shelf = o.order_type === 'ready_stock' || o.order_type === 'mixed';
  return {
    customer: { name: o.customer_name, phone: o.customer_phone, alt_phone: o.customer_alt_phone ?? '' },
    shipping: { address: o.shipping_address, area: o.shipping_area ?? '', district: o.shipping_district },
    // What's free for this order: what's free on the shelf, plus what it already holds.
    items: o.items.map((i) => ({ variant_id: i.variant_id, title: i.title, variant_title: i.variant_title, quantity: i.quantity, unit_price: Number(i.unit_price), thumbnail: i.thumbnail,
      available: shelf && i.variant_id && i.stock_on_hand !== null ? Math.max(0, i.stock_on_hand - (i.stock_reserved ?? 0)) + (i.allocated ? i.quantity : 0) : null })),
    source: o.source, status: o.status === 'confirmed' ? 'confirmed' : 'pending', order_type: o.order_type === 'pre_order' ? 'pre_order' : '',
    customer_note: o.customer_note ?? '', shipping_override: String(Number(o.shipping_total)), discount: Number(o.discount_total) ? String(Number(o.discount_total)) : '',
    advance: { amount: '', method: 'bkash', reference: '' },
    billing_same: o.billing_same_as_shipping,
    billing: { name: o.billing_name ?? '', phone: o.billing_phone ?? '', address: o.billing_address ?? '', area: o.billing_area ?? '', district: o.billing_district ?? '' },
    delivery_timing: (o.delivery_timing ?? '') as OrderDraft['delivery_timing'], delivery_date: o.delivery_date ?? '',
  };
};
// The order as it should be, for /admin/orders/:id/update. A cleared discount is no discount; a cleared delivery charge
// is the district's charge.
export const draftToUpdate = (d: OrderDraft) => ({
  source: d.source, order_type: d.order_type || null,
  customer: { name: d.customer.name, phone: d.customer.phone, alt_phone: d.customer.alt_phone.trim() || null },
  shipping: { address: d.shipping.address, area: d.shipping.area || null, district: d.shipping.district }, customer_note: d.customer_note || null,
  billing: d.billing_same ? null : { name: d.billing.name || null, phone: d.billing.phone || null, address: d.billing.address, area: d.billing.area || null, district: d.billing.district },
  items: d.items.map((i) => ({ variant_id: i.variant_id, quantity: i.quantity, unit_price: i.unit_price, ...(i.variant_id ? {} : { title: i.title, variant_title: i.variant_title }) })),
  shipping_total: d.shipping_override === '' ? undefined : Number(d.shipping_override), discount_total: Number(d.discount || 0),
  ...timingBody(d),
});

// When they want it delivered: as usual, early, later (optionally not before a day), or on a set day.
function WhenSwitch({ timing, date, onChange }: { timing: OrderDraft['delivery_timing']; date: string; onChange: (t: OrderDraft['delivery_timing'], d: string) => void }) {
  const opts: [OrderDraft['delivery_timing'], string, string][] = [['', 'As usual', 'No particular day'], ['early', '⚡ Early', 'As soon as possible'], ['later', '🕒 Later', 'Not now'], ['on_date', '📅 Date', 'On a day they chose']];
  return (
    <div className="space-y-1.5">
      <span role="group" aria-label="When to deliver" className="grid grid-cols-4 gap-0.5 rounded-lg border border-line bg-white p-0.5">
        {opts.map(([v, l, hint]) => (
          <button key={v} type="button" aria-pressed={timing === v} title={hint} onClick={() => onChange(v, v === 'early' || v === '' ? '' : date)}
            className={clsx('truncate rounded-md px-1 py-1.5 text-xs transition', timing === v ? 'bg-indigo-600 font-semibold text-white shadow-sm' : 'text-ink-soft hover:bg-slate-100 hover:text-ink')}>{l}</button>
        ))}
      </span>
      {(timing === 'later' || timing === 'on_date') && (
        <span className="flex items-center gap-2 text-xs text-ink-mute">{timing === 'later' ? 'Not before' : 'Deliver on'}
          <span className="flex-1"><Input type="date" aria-label={timing === 'later' ? 'Not before' : 'Deliver on'} value={date} onChange={(e) => onChange(timing, e.target.value)} /></span></span>
      )}
    </div>
  );
}
