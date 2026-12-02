// Printing orders: what each stage needs on paper, at the size the printer takes.
//   list       any stage: a table of the orders (the courier's pickup list in Courier booked)
//   packing    To pack: what to pick, order by order, with tick boxes
//   packed     Packed: the handover sheet (each parcel, the cash to collect, signatures)
//   labels     Courier booked: one label per parcel, for a label printer: the shop, the consignment ID as a barcode,
//              who it's for, the cash to collect
//   slips      Courier booked / Packed: the packing slip that goes in the parcel
//   invoices   one per order (also sent to the customer as a link)
// The print dialog shows a preview at the chosen size; printing renders the pages outside the app (so nothing else
// prints) with the page size set for the printer, then clears them away. The chosen size is remembered per document.
import { useQuery } from '@tanstack/react-query';
import JsBarcode from 'jsbarcode';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ContentDialog } from '../../components/ContentDialog.tsx';
import { Button, clsx } from '../../components/ui.tsx';
import { api } from '../../lib/api.ts';
import { label, taka } from '../../lib/format.ts';
import { packingText } from './OrderModals.tsx';
import type { OrderCard } from './shared.tsx';

// ---------------------------------------------------------------- what's printed

export type PrintOrder = {
  id: string; display_id: number; placed_at: string; payment_method: string;
  customer_name: string; customer_phone: string; customer_alt_phone?: string | null;
  shipping_address: string; shipping_area: string | null; shipping_district: string; customer_note: string | null;
  billing?: { name: string | null; phone: string | null; address: string; area: string | null; district: string } | null;
  subtotal: number; shipping_total: number; discount_total: number; total: number; paid: number; outstanding: number;
  items: { title: string; variant_title: string | null; sku: string | null; quantity: number; unit_price: number; remaining: number }[];
  parcels: { id: string; status: string; courier: string; consignment_id: string | null; tracking_code: string | null; cod_amount: number | null }[];
};
const n = (x: unknown) => Number(x ?? 0) || 0;
export const fromCard = (o: OrderCard): PrintOrder => ({
  id: o.id, display_id: o.display_id, placed_at: o.placed_at, payment_method: o.payment_method, customer_name: o.customer_name, customer_phone: o.customer_phone,
  customer_alt_phone: o.customer_alt_phone, shipping_address: o.shipping_address, shipping_area: o.shipping_area, shipping_district: o.shipping_district, customer_note: o.customer_note,
  subtotal: n(o.subtotal), shipping_total: n(o.shipping_total), discount_total: n(o.discount_total), total: n(o.total), paid: n(o.paid_total) - n(o.refunded_total), outstanding: n(o.outstanding),
  items: o.items.map((i) => ({ title: i.title, variant_title: i.variant_title, sku: i.sku, quantity: i.quantity, unit_price: n(i.unit_price), remaining: i.remaining })),
  parcels: o.parcels.map((p) => ({ id: p.id, status: p.status, courier: p.courier, consignment_id: p.consignment_id, tracking_code: p.tracking_code, cod_amount: p.cod_amount === null ? null : n(p.cod_amount) })),
});

// The order page's order (its billing address too).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const fromDetail = (o: Record<string, any>, outstanding: number): PrintOrder => ({
  id: o.id, display_id: o.display_id, placed_at: o.placed_at ?? o.created_at, payment_method: o.payment_method, customer_name: o.customer_name, customer_phone: o.customer_phone,
  customer_alt_phone: o.customer_alt_phone, shipping_address: o.shipping_address, shipping_area: o.shipping_area, shipping_district: o.shipping_district, customer_note: o.customer_note,
  billing: o.billing_same_as_shipping ? null : { name: o.billing_name, phone: o.billing_phone, address: o.billing_address, area: o.billing_area, district: o.billing_district },
  subtotal: n(o.subtotal), shipping_total: n(o.shipping_total), discount_total: n(o.discount_total), total: n(o.total), paid: n(o.paid_total) - n(o.refunded_total), outstanding,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  items: o.items.map((i: any) => ({ title: i.title, variant_title: i.variant_title, sku: i.sku, quantity: i.quantity, unit_price: n(i.unit_price), remaining: i.quantity - (i.fulfilled_quantity ?? 0) })),
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  parcels: o.parcels.filter((p: any) => p.status !== 'cancelled').map((p: any) => ({ id: p.id, status: p.status, courier: p.courier, consignment_id: p.consignment_id, tracking_code: p.tracking_code, cod_amount: p.cod_amount === null ? null : n(p.cod_amount) })),
});

type Store = { name: string; logo_url: string; tagline: string; address: string; order_phone: string; hotline: string; email: string; invoice_phone: string; invoice_email: string; invoice_address: string };
const useStore = () => useQuery({ queryKey: ['store-settings'], queryFn: () => api<{ store: Store }>('/store/settings'), staleTime: 5 * 60_000 }).data?.store;
const phoneOf = (s: Store) => s.invoice_phone || s.order_phone || s.hotline;
const addressOf = (s: Store) => s.invoice_address || s.address;
const placeOf = (o: Pick<PrintOrder, 'shipping_area' | 'shipping_district'>) => [o.shipping_area, o.shipping_district].filter(Boolean).join(', ');
const dateOf = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const COURIER: Record<string, string> = { steadfast: 'Steadfast', redx: 'RedX', pathao: 'Pathao', manual: 'Own delivery' };

// ---------------------------------------------------------------- documents and sizes

export type DocKind = 'list' | 'packing' | 'packed' | 'labels' | 'slips' | 'invoices';
type SizeKey = '100x150' | '100x100' | '75x100' | 'sheet4' | 'a4' | 'a4l' | 'a5';
const SIZES: Record<SizeKey, { w: number; h: number; name: string; label?: boolean }> = {
  '100x150': { w: 100, h: 150, name: '4 × 6 in label (100 × 150 mm)', label: true },
  '100x100': { w: 100, h: 100, name: '4 × 4 in label (100 × 100 mm)', label: true },
  '75x100': { w: 75, h: 100, name: '3 × 4 in label (75 × 100 mm)', label: true },
  sheet4: { w: 210, h: 297, name: 'A4 sheet, 4 labels (A6 each)' },
  a4: { w: 210, h: 297, name: 'A4' },
  a4l: { w: 297, h: 210, name: 'A4 landscape' },
  a5: { w: 148, h: 210, name: 'A5' },
};
export const DOCS: Record<DocKind, { title: string; hint: string; sizes: SizeKey[] }> = {
  list: { title: 'Order list', hint: 'A table of these orders, to check off or hand over', sizes: ['a4l', 'a4'] },
  packing: { title: 'Packing list', hint: 'What to pick, order by order, with tick boxes', sizes: ['a4', 'a5'] },
  packed: { title: 'Packed list', hint: 'Handover sheet: each parcel, the cash to collect, signatures', sizes: ['a4', 'a4l'] },
  labels: { title: 'Courier labels', hint: 'One per parcel: consignment barcode, address, cash to collect', sizes: ['100x150', '100x100', '75x100', 'sheet4'] },
  slips: { title: 'Packing slips', hint: 'Goes in the parcel: what\'s inside and what to pay', sizes: ['100x150', '100x100', 'a5', 'a4'] },
  invoices: { title: 'Invoices', hint: 'One per order, with prices and what\'s paid', sizes: ['a4', 'a5'] },
};
const sizeKey = (k: DocKind) => `print.size.${k}`;
const savedSize = (k: DocKind): SizeKey => { const v = localStorage.getItem(sizeKey(k)) as SizeKey | null; return v && DOCS[k].sizes.includes(v) ? v : DOCS[k].sizes[0]; };
// Fixed pages (labels and slips on a label printer, label sheets) fill the paper edge to edge; the rest flow with margins.
const fixed = (k: DocKind, s: SizeKey) => s === 'sheet4' || !!SIZES[s].label;

// A barcode (Code 128) that stretches to its box. A value it can't encode leaves it blank.
function Barcode({ value, height }: { value: string; height: string }) {
  const ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    try {
      JsBarcode(el, value, { format: 'CODE128', displayValue: false, margin: 0, width: 2, height: 80, background: '#ffffff' });
      // JsBarcode sizes it in pixels: it stretches to its box instead (bars keep their proportions across the width).
      el.removeAttribute('width'); el.removeAttribute('height');
      el.setAttribute('preserveAspectRatio', 'none');
      el.setAttribute('style', `width: 100%; height: ${height}; display: block;`);
    } catch { el.innerHTML = ''; }
  }, [value, height]);
  return <svg ref={ref} aria-label={`Barcode ${value}`} style={{ width: '100%', height, display: 'block' }} />;
}

function Brand({ s, size = 1 }: { s: Store; size?: number }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: `${2 * size}mm`, minWidth: 0 }}>
      {s.logo_url && <img src={s.logo_url} alt="" style={{ height: `${8 * size}mm`, width: `${8 * size}mm`, objectFit: 'contain', borderRadius: '1mm' }} />}
      <div style={{ minWidth: 0 }}>
        <div style={{ fontWeight: 800, fontSize: `${11 * size}pt`, lineHeight: 1.1 }}>{s.name}</div>
        {phoneOf(s) && <div style={{ fontSize: `${7.5 * size}pt` }}>{phoneOf(s)}</div>}
      </div>
    </div>
  );
}

// One courier label: the shop and the courier, the consignment ID as a barcode, who it's for (big), what's inside,
// the cash to collect, where to return it. Type scales with the width; a short label (4×4, 3×4) keeps the essentials.
function Label({ o, p, s, w, h }: { o: PrintOrder; p: PrintOrder['parcels'][number] | null; s: Store; w: number; h: number }) {
  const k = w / 100; // type scale
  const short = h < 120;
  const cod = p ? n(p.cod_amount) : o.outstanding;
  const code = p?.consignment_id ?? null;
  const units = o.items.reduce((t, i) => t + i.quantity, 0);
  const pt = (x: number) => `${x * k}pt`;
  const mm = (x: number) => `${x * k}mm`;
  const cap: CSSProperties = { fontSize: pt(6.5), textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 600 };
  return (
    <div style={{ width: `${w}mm`, height: `${h}mm`, padding: mm(3), boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: mm(short ? 1.5 : 2), fontFamily: 'Inter, Arial, sans-serif', color: '#000', overflow: 'hidden', background: '#fff' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '2mm', borderBottom: '0.4mm solid #000', paddingBottom: mm(1.5) }}>
        <Brand s={s} size={k} />
        <div style={{ textAlign: 'right', flexShrink: 0 }}>
          <div style={{ fontSize: pt(10), fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{COURIER[p?.courier ?? 'manual'] ?? label(p?.courier ?? '')}</div>
          <div style={{ fontSize: pt(7.5) }}>{dateOf(o.placed_at)}</div>
        </div>
      </div>
      {/* The consignment ID, as the courier scans it (own delivery: the order number) */}
      <div>
        <Barcode value={code ?? String(o.display_id)} height={mm(short ? 10 : 15)} />
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginTop: mm(1) }}>
          <span style={cap}>{code ? 'Consignment' : 'Order'}</span>
          <span style={{ fontSize: pt(code ? 14 : 13), fontWeight: 800, fontFamily: 'ui-monospace, Menlo, monospace', letterSpacing: '0.04em' }}>{code ?? `#${o.display_id}`}</span>
        </div>
        {p?.tracking_code && p.tracking_code !== code && <div style={{ fontSize: pt(7), textAlign: 'right' }}>Tracking {p.tracking_code}</div>}
      </div>
      <div style={{ ...(short ? { flex: 1, minHeight: 0 } : {}), border: '0.5mm solid #000', borderRadius: '1.5mm', padding: mm(2), overflow: 'hidden' }}>
        <div style={cap}>Deliver to</div>
        <div style={{ fontSize: pt(short ? 12 : 15), fontWeight: 800, lineHeight: 1.15 }}>{o.customer_name}</div>
        <div style={{ fontSize: pt(short ? 11.5 : 14), fontWeight: 800, letterSpacing: '0.02em' }}>{o.customer_phone}{o.customer_alt_phone ? <span style={{ fontWeight: 600, fontSize: pt(short ? 9 : 10.5) }}> · {o.customer_alt_phone}</span> : null}</div>
        <div style={{ fontSize: pt(short ? 9 : 11), lineHeight: 1.3, marginTop: mm(1) }}>{o.shipping_address}{o.shipping_area ? `, ${o.shipping_area}` : ''}</div>
        <div style={{ fontSize: pt(short ? 11.5 : 14), fontWeight: 900, textTransform: 'uppercase', marginTop: mm(0.5) }}>{o.shipping_district}</div>
      </div>
      {!short && (
        <div style={{ flex: 1, minHeight: 0, border: '0.3mm solid #000', borderRadius: '1.5mm', padding: `${mm(1.5)} ${mm(2)}`, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <div style={{ ...cap, display: 'flex', justifyContent: 'space-between' }}><span>Contents</span><span>{units} item{units === 1 ? '' : 's'} · Order #{o.display_id}</span></div>
          <div style={{ flex: 1, minHeight: 0, overflow: 'hidden', fontSize: pt(8.5), lineHeight: 1.35, marginTop: mm(0.5) }}>
            {o.items.map((i, x) => <div key={x} style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}><b>{i.quantity}×</b> {i.title}{i.variant_title ? ` · ${i.variant_title}` : ''}</div>)}
          </div>
          {o.customer_note && <div style={{ fontSize: pt(7.5), borderTop: '0.3mm dashed #000', paddingTop: mm(0.8), marginTop: mm(0.8), overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' } as CSSProperties}>Note: {o.customer_note}</div>}
        </div>
      )}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: mm(2), background: '#000', color: '#fff', borderRadius: '1.5mm', padding: `${mm(1.5)} ${mm(2.5)}` }}>
        <div>
          <div style={{ ...cap, color: '#fff' }}>{cod > 0 ? 'Cash to collect' : 'Payment'}</div>
          <div style={{ fontSize: pt(short ? 15 : 19), fontWeight: 900, lineHeight: 1.05 }}>{cod > 0 ? taka(cod) : 'PAID'}</div>
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ ...cap, color: '#fff' }}>Order</div>
          <div style={{ fontSize: pt(short ? 12 : 14), fontWeight: 800 }}>#{o.display_id}</div>
        </div>
      </div>
      <div style={{ fontSize: pt(6.5), overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
        Return to: {s.name}{addressOf(s) ? `, ${addressOf(s)}` : ''}{phoneOf(s) ? ` · ${phoneOf(s)}` : ''}</div>
    </div>
  );
}
type LabelOf = { o: PrintOrder; p: PrintOrder['parcels'][number] | null };
const labelsOf = (orders: PrintOrder[]): LabelOf[] => orders.flatMap((o): LabelOf[] => {
  const ps = o.parcels.filter((p) => p.status === 'packed' || p.status === 'shipped');
  return ps.length ? ps.map((p) => ({ o, p })) : [{ o, p: null }];
});

// The packing slip: goes in the parcel.
function Slip({ o, s, w, h, page }: { o: PrintOrder; s: Store; w: number; h: number | null; page: boolean }) {
  const k = Math.min(1.2, w / 100);
  const max = h ? Math.max(3, Math.floor((h - 95 * k) / (6 * k))) : 99; // the lines that fit; the rest summed up
  const shown = o.items.slice(0, max);
  return (
    <div style={{ width: `${w}mm`, ...(h ? { height: `${h}mm`, overflow: 'hidden' } : {}), padding: page ? `${4 * k}mm` : 0, boxSizing: 'border-box', fontFamily: 'Inter, Arial, sans-serif', color: '#000', background: '#fff', fontSize: `${8.5 * k}pt` }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '3mm', borderBottom: '0.4mm solid #000', paddingBottom: `${2 * k}mm` }}>
        <Brand s={s} size={k} />
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: `${7 * k}pt`, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Packing slip</div>
          <div style={{ fontSize: `${14 * k}pt`, fontWeight: 800 }}>#{o.display_id}</div>
          <div style={{ fontSize: `${7.5 * k}pt` }}>{dateOf(o.placed_at)}</div>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '3mm', margin: `${2.5 * k}mm 0` }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize: `${7 * k}pt`, textTransform: 'uppercase', letterSpacing: '0.06em' }}>Deliver to</div>
          <div style={{ fontWeight: 800, fontSize: `${10.5 * k}pt` }}>{o.customer_name} · {o.customer_phone}</div>
          <div>{o.shipping_address}{o.shipping_area ? `, ${o.shipping_area}` : ''}, <b>{o.shipping_district}</b></div>
        </div>
        <div style={{ width: `${30 * k}mm`, flexShrink: 0 }}><Barcode value={String(o.display_id)} height={`${8 * k}mm`} /></div>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <tbody>
          {shown.map((i, x) => (
            <tr key={x} style={{ borderBottom: '0.2mm solid #999' }}>
              <td style={{ width: `${5 * k}mm`, padding: `${1 * k}mm 0`, verticalAlign: 'top' }}>☐</td>
              <td style={{ padding: `${1 * k}mm 0` }}>{i.title}{i.variant_title ? ` · ${i.variant_title}` : ''}{i.sku ? <span style={{ color: '#555' }}> [{i.sku}]</span> : null}</td>
              <td style={{ textAlign: 'right', fontWeight: 800, whiteSpace: 'nowrap', paddingLeft: '2mm' }}>× {i.quantity}</td>
            </tr>
          ))}
          {o.items.length > shown.length && <tr><td /><td colSpan={2} style={{ padding: `${1 * k}mm 0`, fontStyle: 'italic' }}>+ {o.items.length - shown.length} more item(s)</td></tr>}
        </tbody>
      </table>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: `${2.5 * k}mm` }}>
        <span>{o.items.reduce((t, i) => t + i.quantity, 0)} item(s) · Total {taka(o.total)}{o.paid > 0 ? ` · Paid ${taka(o.paid)}` : ''}</span>
        <span style={{ border: '0.4mm solid #000', borderRadius: '1mm', padding: `${0.8 * k}mm ${2 * k}mm`, fontWeight: 900, fontSize: `${11 * k}pt` }}>{o.outstanding > 0 ? `Pay ${taka(o.outstanding)}` : 'PAID'}</span>
      </div>
      {o.customer_note && <div style={{ marginTop: `${2 * k}mm`, border: '0.3mm dashed #000', padding: `${1 * k}mm ${2 * k}mm` }}>Note: {o.customer_note}</div>}
      <div style={{ marginTop: `${3 * k}mm`, textAlign: 'center', fontSize: `${7.5 * k}pt` }}>Thank you for shopping with {s.name}!{phoneOf(s) ? ` Questions? ${phoneOf(s)}` : ''}</div>
    </div>
  );
}

function Invoice({ o, s }: { o: PrintOrder; s: Store }) {
  const b = o.billing;
  return (
    <div style={{ fontFamily: 'Inter, Arial, sans-serif', color: '#000', fontSize: '9.5pt' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', borderBottom: '0.5mm solid #000', paddingBottom: '4mm' }}>
        <div>
          <Brand s={s} size={1.25} />
          {(addressOf(s) || s.invoice_email || s.email) && <div style={{ marginTop: '2mm', fontSize: '8pt', lineHeight: 1.45 }}>{[addressOf(s), s.invoice_email || s.email].filter(Boolean).join(' · ')}</div>}
        </div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '20pt', fontWeight: 900, letterSpacing: '0.02em' }}>INVOICE</div>
          <div style={{ fontWeight: 700 }}>#{o.display_id}</div>
          <div>{dateOf(o.placed_at)}</div>
          <div style={{ width: '38mm', marginTop: '1.5mm', marginLeft: 'auto' }}><Barcode value={String(o.display_id)} height="8mm" /></div>
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6mm', margin: '5mm 0' }}>
        <div><div style={{ fontSize: '7.5pt', textTransform: 'uppercase', letterSpacing: '0.06em', color: '#555' }}>Billed to</div>
          <b>{b?.name || o.customer_name}</b><br />{b?.phone || o.customer_phone}<br />{b ? [b.address, b.area, b.district].filter(Boolean).join(', ') : [o.shipping_address, o.shipping_area, o.shipping_district].filter(Boolean).join(', ')}</div>
        <div><div style={{ fontSize: '7.5pt', textTransform: 'uppercase', letterSpacing: '0.06em', color: '#555' }}>Delivered to</div>
          <b>{o.customer_name}</b><br />{o.customer_phone}<br />{[o.shipping_address, o.shipping_area, o.shipping_district].filter(Boolean).join(', ')}</div>
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr style={{ borderTop: '0.4mm solid #000', borderBottom: '0.4mm solid #000', fontSize: '7.5pt', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
          <th style={{ textAlign: 'left', padding: '1.5mm 0' }}>Item</th><th style={{ textAlign: 'right' }}>Qty</th><th style={{ textAlign: 'right' }}>Price</th><th style={{ textAlign: 'right' }}>Amount</th></tr></thead>
        <tbody>{o.items.map((i, x) => (
          <tr key={x} style={{ borderBottom: '0.2mm solid #bbb' }}>
            <td style={{ padding: '1.8mm 2mm 1.8mm 0' }}>{i.title}{i.variant_title ? ` · ${i.variant_title}` : ''}{i.sku && <div style={{ fontSize: '7.5pt', color: '#555' }}>{i.sku}</div>}</td>
            <td style={{ textAlign: 'right' }}>{i.quantity}</td><td style={{ textAlign: 'right' }}>{taka(i.unit_price)}</td><td style={{ textAlign: 'right' }}>{taka(i.unit_price * i.quantity)}</td>
          </tr>))}</tbody>
      </table>
      <table style={{ marginLeft: 'auto', marginTop: '4mm', minWidth: '62mm', borderCollapse: 'collapse' }}>
        <tbody>
          <tr><td style={{ padding: '0.8mm 0' }}>Subtotal</td><td style={{ textAlign: 'right' }}>{taka(o.subtotal)}</td></tr>
          <tr><td style={{ padding: '0.8mm 0' }}>Delivery</td><td style={{ textAlign: 'right' }}>{taka(o.shipping_total)}</td></tr>
          {o.discount_total > 0 && <tr><td style={{ padding: '0.8mm 0' }}>Discount</td><td style={{ textAlign: 'right' }}>−{taka(o.discount_total)}</td></tr>}
          <tr style={{ borderTop: '0.4mm solid #000', fontWeight: 800, fontSize: '11pt' }}><td style={{ padding: '1.5mm 0' }}>Total</td><td style={{ textAlign: 'right' }}>{taka(o.total)}</td></tr>
          {o.paid > 0 && <tr><td style={{ padding: '0.8mm 0' }}>Paid</td><td style={{ textAlign: 'right' }}>−{taka(o.paid)}</td></tr>}
          <tr style={{ fontWeight: 800 }}><td style={{ padding: '0.8mm 0' }}>{o.outstanding > 0 ? (o.payment_method === 'cod' ? 'To pay on delivery' : 'Due') : 'Balance'}</td><td style={{ textAlign: 'right' }}>{taka(o.outstanding)}</td></tr>
        </tbody>
      </table>
      <div style={{ marginTop: '8mm', borderTop: '0.2mm solid #999', paddingTop: '2.5mm', textAlign: 'center', fontSize: '8pt' }}>
        Payment: {o.payment_method === 'cod' ? 'Cash on delivery' : label(o.payment_method)} · Thank you for shopping with {s.name}.</div>
    </div>
  );
}

const th: CSSProperties = { textAlign: 'left', padding: '1.5mm 1.5mm', borderBottom: '0.4mm solid #000', fontSize: '7.5pt', textTransform: 'uppercase', letterSpacing: '0.04em', whiteSpace: 'nowrap' };
const td: CSSProperties = { padding: '1.6mm 1.5mm', borderBottom: '0.2mm solid #bbb', verticalAlign: 'top' };
function DocHead({ s, title, sub }: { s: Store; title: string; sub: string }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', borderBottom: '0.5mm solid #000', paddingBottom: '2.5mm', marginBottom: '3mm' }}>
      <Brand s={s} />
      <div style={{ textAlign: 'right' }}><div style={{ fontSize: '13pt', fontWeight: 800 }}>{title}</div><div style={{ fontSize: '8pt' }}>{sub}</div></div>
    </div>
  );
}
const printedAt = () => new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function OrderList({ orders, s, title, consignment }: { orders: PrintOrder[]; s: Store; title: string; consignment: boolean }) {
  const due = orders.reduce((t, o) => t + o.outstanding, 0);
  return (
    <div style={{ fontFamily: 'Inter, Arial, sans-serif', color: '#000', fontSize: '8.5pt' }}>
      <DocHead s={s} title={title} sub={`${orders.length} order${orders.length === 1 ? '' : 's'} · to collect ${taka(due)} · printed ${printedAt()}`} />
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr><th style={th}>✓</th><th style={th}>Order</th><th style={th}>Customer</th><th style={th}>Address</th><th style={th}>Items</th>
          {consignment && <th style={th}>Consignment</th>}<th style={{ ...th, textAlign: 'right' }}>Collect</th></tr></thead>
        <tbody>{orders.map((o) => {
          const p = o.parcels.find((x) => x.consignment_id && (x.status === 'packed' || x.status === 'shipped')) ?? o.parcels.find((x) => x.consignment_id);
          return (
            <tr key={o.id} style={{ breakInside: 'avoid' }}>
              <td style={{ ...td, width: '5mm' }}>☐</td>
              <td style={{ ...td, whiteSpace: 'nowrap' }}><b>#{o.display_id}</b><div style={{ fontSize: '7pt' }}>{dateOf(o.placed_at)}</div></td>
              <td style={td}><b>{o.customer_name}</b><div>{o.customer_phone}</div></td>
              <td style={td}>{o.shipping_address}{o.shipping_area ? `, ${o.shipping_area}` : ''}, <b>{o.shipping_district}</b></td>
              <td style={td}>{o.items.map((i) => `${i.quantity}× ${i.title}${i.variant_title ? ` (${i.variant_title})` : ''}`).join(', ')}</td>
              {consignment && <td style={{ ...td, whiteSpace: 'nowrap' }}>{p ? <><b style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{p.consignment_id}</b><div style={{ fontSize: '7pt' }}>{COURIER[p.courier] ?? p.courier}</div></> : '—'}</td>}
              <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 700 }}>{o.outstanding > 0 ? taka(o.outstanding) : 'Paid'}</td>
            </tr>
          );
        })}</tbody>
      </table>
    </div>
  );
}

function PackedList({ orders, s }: { orders: PrintOrder[]; s: Store }) {
  const due = orders.reduce((t, o) => t + o.outstanding, 0);
  return (
    <div style={{ fontFamily: 'Inter, Arial, sans-serif', color: '#000', fontSize: '8.5pt' }}>
      <DocHead s={s} title="Packed list · handover" sub={`${orders.length} parcel${orders.length === 1 ? '' : 's'} · cash to collect ${taka(due)} · ${printedAt()}`} />
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr><th style={th}>#</th><th style={th}>Order</th><th style={th}>Customer</th><th style={th}>Address</th><th style={{ ...th, textAlign: 'center' }}>Items</th>
          <th style={{ ...th, textAlign: 'right' }}>Collect</th><th style={th}>Delivered / note</th></tr></thead>
        <tbody>{orders.map((o, x) => (
          <tr key={o.id} style={{ breakInside: 'avoid' }}>
            <td style={{ ...td, width: '6mm' }}>{x + 1}</td>
            <td style={{ ...td, whiteSpace: 'nowrap' }}><b>#{o.display_id}</b></td>
            <td style={td}><b>{o.customer_name}</b><div>{o.customer_phone}</div></td>
            <td style={td}>{o.shipping_address}{o.shipping_area ? `, ${o.shipping_area}` : ''}, <b>{o.shipping_district}</b>{o.customer_note && <div style={{ fontStyle: 'italic' }}>“{o.customer_note}”</div>}</td>
            <td style={{ ...td, textAlign: 'center' }}>{o.items.reduce((t, i) => t + i.quantity, 0)}</td>
            <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 800 }}>{o.outstanding > 0 ? taka(o.outstanding) : 'Paid'}</td>
            <td style={{ ...td, width: '32mm' }} />
          </tr>))}
          <tr><td colSpan={5} style={{ padding: '2mm 1.5mm', fontWeight: 800, textAlign: 'right' }}>Total to collect</td><td style={{ padding: '2mm 1.5mm', textAlign: 'right', fontWeight: 900 }}>{taka(due)}</td><td /></tr>
        </tbody>
      </table>
      <div style={{ display: 'flex', gap: '12mm', marginTop: '14mm' }}>
        {['Handed over by', 'Received by (name, phone)', 'Date & time'].map((x) => <div key={x} style={{ flex: 1, borderTop: '0.3mm solid #000', paddingTop: '1.5mm', fontSize: '8pt' }}>{x}</div>)}
      </div>
    </div>
  );
}

function PackingList({ orders, s }: { orders: PrintOrder[]; s: Store }) {
  const left = orders.map((o) => ({ o, items: o.items.filter((i) => i.remaining > 0) })).filter((x) => x.items.length);
  const units = left.reduce((t, x) => t + x.items.reduce((u, i) => u + i.remaining, 0), 0);
  return (
    <div style={{ fontFamily: 'Inter, Arial, sans-serif', color: '#000', fontSize: '9pt' }}>
      <DocHead s={s} title="Packing list" sub={`${left.length} order${left.length === 1 ? '' : 's'} · ${units} unit${units === 1 ? '' : 's'} · ${printedAt()}`} />
      {left.map(({ o, items }) => (
        <div key={o.id} style={{ breakInside: 'avoid', border: '0.3mm solid #000', borderRadius: '1.5mm', marginBottom: '3mm', overflow: 'hidden' }}>
          <div style={{ display: 'flex', gap: '3mm', alignItems: 'baseline', background: '#eee', padding: '1.5mm 2.5mm', borderBottom: '0.3mm solid #000' }}>
            <b style={{ fontSize: '11pt' }}>#{o.display_id}</b><b>{o.customer_name}</b><span>{o.customer_phone}</span><span>{placeOf(o)}</span>
            <span style={{ marginLeft: 'auto', fontWeight: 700 }}>{items.reduce((u, i) => u + i.remaining, 0)} units</span>
          </div>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}><tbody>{items.map((i, x) => (
            <tr key={x}><td style={{ ...td, width: '6mm', fontSize: '11pt' }}>☐</td><td style={td}>{i.title}{i.variant_title ? ` · ${i.variant_title}` : ''}</td>
              <td style={{ ...td, color: '#555' }}>{i.sku ?? ''}</td><td style={{ ...td, textAlign: 'right', fontWeight: 800, fontSize: '11pt' }}>× {i.remaining}</td></tr>))}</tbody></table>
          {o.customer_note && <div style={{ padding: '1.5mm 2.5mm', fontStyle: 'italic' }}>Note: {o.customer_note}</div>}
        </div>
      ))}
      {!left.length && <p>Nothing left to pack in these orders.</p>}
    </div>
  );
}

// The pages for a document at a size: fixed pages (labels, label-size slips, label sheets) or flowing content.
function Pages({ kind, size, orders, s, title, consignment, limit }: { kind: DocKind; size: SizeKey; orders: PrintOrder[]; s: Store; title: string; consignment: boolean; limit?: number }) {
  const z = SIZES[size];
  const page = (key: string | number, child: ReactNode) => <div key={key} className="print-page" style={{ width: `${z.w}mm`, height: `${z.h}mm`, overflow: 'hidden', background: '#fff', breakAfter: 'page' }}>{child}</div>;
  if (kind === 'labels') {
    const all = labelsOf(orders).slice(0, limit);
    if (size === 'sheet4') {
      const sheets: (typeof all)[] = [];
      for (let i = 0; i < all.length; i += 4) sheets.push(all.slice(i, i + 4));
      return <>{sheets.map((sh, x) => page(x, <div style={{ display: 'grid', gridTemplateColumns: '105mm 105mm', gridTemplateRows: '148.5mm 148.5mm' }}>
        {sh.map(({ o, p }) => <div key={`${o.id}:${p?.id ?? ''}`} style={{ outline: '0.2mm dashed #bbb', outlineOffset: '-0.1mm' }}><Label o={o} p={p} s={s} w={105} h={148.5} /></div>)}</div>))}</>;
    }
    return <>{all.map(({ o, p }) => page(`${o.id}:${p?.id ?? ''}`, <Label o={o} p={p} s={s} w={z.w} h={z.h} />))}</>;
  }
  if (kind === 'slips' && z.label) return <>{orders.slice(0, limit).map((o) => page(o.id, <Slip o={o} s={s} w={z.w} h={z.h} page />))}</>;
  // Flowing: the page's margins come from @page (10 mm), one document after another.
  const flow = (key: string | number, child: ReactNode, breakAfter = false) => <div key={key} style={{ breakAfter: breakAfter ? 'page' : 'auto' }}>{child}</div>;
  if (kind === 'slips') return <>{orders.slice(0, limit).map((o) => flow(o.id, <Slip o={o} s={s} w={z.w - 20} h={null} page={false} />, true))}</>;
  if (kind === 'invoices') return <>{orders.slice(0, limit).map((o) => flow(o.id, <Invoice o={o} s={s} />, true))}</>;
  if (kind === 'packing') return <PackingList orders={orders} s={s} />;
  if (kind === 'packed') return <PackedList orders={orders} s={s} />;
  return <OrderList orders={orders} s={s} title={title} consignment={consignment} />;
}
const countOf = (kind: DocKind, orders: PrintOrder[]) => (kind === 'labels' ? labelsOf(orders).length : kind === 'slips' || kind === 'invoices' ? orders.length : 1);
const unitOf = (kind: DocKind, c: number) => (kind === 'labels' ? `label${c === 1 ? '' : 's'}` : kind === 'slips' ? `slip${c === 1 ? '' : 's'}` : kind === 'invoices' ? `invoice${c === 1 ? '' : 's'}` : 'document');

// Print: the pages go outside the app (so only they print), with the page size and margins for the printer.
function PrintRoot({ kind, size, orders, s, title, consignment, onDone }: { kind: DocKind; size: SizeKey; orders: PrintOrder[]; s: Store; title: string; consignment: boolean; onDone: () => void }) {
  const z = SIZES[size];
  const done = useRef(onDone);
  done.current = onDone;
  // Once per print (React runs effects twice in development: one print window, not two).
  const started = useRef(false);
  useEffect(() => {
    const finish = () => done.current();
    window.addEventListener('afterprint', finish);
    if (!started.current) {
      started.current = true;
      // Once the logo and barcodes are in.
      const imgs = [...document.querySelectorAll<HTMLImageElement>('#print-root img')];
      Promise.race([Promise.all(imgs.map((i) => (i.complete ? null : new Promise((r) => { i.onload = r; i.onerror = r; })))), new Promise((r) => setTimeout(r, 1500))])
        .then(() => requestAnimationFrame(() => { window.print(); setTimeout(() => done.current(), 500); }));
    }
    return () => window.removeEventListener('afterprint', finish);
  }, []);
  const margin = fixed(kind, size) ? '0' : '10mm';
  return createPortal(
    <div id="print-root">
      <style>{`#print-root { display: none; }
        @media print {
          @page { size: ${z.w}mm ${z.h}mm; margin: ${margin}; }
          html, body { background: #fff !important; height: auto !important; overflow: visible !important; }
          body > *:not(#print-root) { display: none !important; }
          #print-root { display: block !important; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          #print-root .print-page:last-child { break-after: auto !important; }
        }`}</style>
      <Pages kind={kind} size={size} orders={orders} s={s} title={title} consignment={consignment} />
    </div>,
    document.body,
  );
}

// ---------------------------------------------------------------- the dialog

// Print for the ticked orders, or (none ticked) every order in the tab: the documents this stage needs, the size, a
// preview, and Print. The packing list can also go to WhatsApp or email as text.
export function PrintDialog({ open, kinds, initial, orders: ticked, loadAll, title, consignment, onClose }: {
  open: boolean; kinds: DocKind[]; initial?: DocKind; orders: PrintOrder[]; title: string; consignment?: boolean; onClose: () => void;
  loadAll?: () => Promise<PrintOrder[]>; // the whole tab, when nothing is ticked
}) {
  const s = useStore();
  const [kind, setKind] = useState<DocKind>(initial ?? kinds[0]);
  const [size, setSize] = useState<SizeKey>(savedSize(initial ?? kinds[0]));
  const [all, setAll] = useState<PrintOrder[] | null>(null);
  const [printing, setPrinting] = useState(false);
  useEffect(() => { if (open) { const k = initial ?? kinds[0]; setKind(k); setSize(savedSize(k)); } }, [open, initial]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (open && !ticked.length && loadAll) { setAll(null); loadAll().then(setAll).catch(() => setAll([])); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!open) return null;
  const orders = ticked.length ? ticked : all ?? [];
  const loading = !ticked.length && all === null && !!loadAll;
  const pick = (k: DocKind) => { setKind(k); setSize(savedSize(k)); };
  const pickSize = (z: SizeKey) => { setSize(z); localStorage.setItem(sizeKey(kind), z); };
  const c = countOf(kind, orders);
  const z = SIZES[size];
  // The preview: the first page at the chosen size, scaled to fit.
  const box = { w: 430, h: 470 };
  const scale = Math.min(box.w / (z.w * 3.7795), box.h / (z.h * 3.7795), 1.4);
  const fixedPage = fixed(kind, size);
  return (
    <>
      <ContentDialog label={`Print ${DOCS[kind].title.toLowerCase()}`} onClose={onClose} maxWidth={880} className="h-[min(100%,620px)]">
        <header className="flex shrink-0 items-center gap-2.5 bg-[#151517] px-4 py-2.5 text-white">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/10" aria-hidden><PrinterIcon /></span>
          <div className="min-w-0"><h2 className="text-[15px] font-bold leading-tight tracking-tight">Print</h2>
            <p className="truncate text-xs text-zinc-400">{loading ? 'Loading the orders…' : `${ticked.length ? `${orders.length} ticked` : `All ${orders.length} in ${title}`} order${orders.length === 1 ? '' : 's'}`}</p></div>
          <button onClick={onClose} className="ml-auto rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white" aria-label="Close">✕</button>
        </header>
        <div className="grid min-h-0 flex-1 md:grid-cols-[17rem_1fr]">
          <nav className="min-h-0 space-y-4 overflow-y-auto border-r border-line bg-[#F3F2ED] p-2.5">
            <section>
              <h4 className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-ink-mute">What to print</h4>
              <div className="space-y-1">{kinds.map((k) => (
                <button key={k} type="button" aria-pressed={kind === k} onClick={() => pick(k)}
                  className={clsx('flex w-full flex-col rounded-lg border px-2.5 py-2 text-left transition', kind === k ? 'border-brand bg-white shadow-sm ring-2 ring-brand-lime/40' : 'border-transparent hover:border-line hover:bg-white')}>
                  <span className="text-[13px] font-semibold text-ink">{DOCS[k].title}</span><span className="mt-0.5 text-[11px] leading-snug text-ink-mute">{DOCS[k].hint}</span>
                </button>))}</div>
            </section>
            <section>
              <h4 className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-ink-mute">Paper</h4>
              <div className="space-y-1">{DOCS[kind].sizes.map((k) => (
                <label key={k} className={clsx('flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13px]', size === k ? 'bg-white font-semibold text-ink shadow-sm' : 'text-ink-soft hover:bg-white/70')}>
                  <input type="radio" name="print-size" className="accent-brand" checked={size === k} onChange={() => pickSize(k)} />{SIZES[k].name}</label>))}</div>
              {SIZES[size].label && <p className="mt-1.5 px-1 text-[11px] leading-snug text-ink-mute">In the print window pick the label printer, and the same paper size; margins: none.</p>}
            </section>
          </nav>
          <div className="flex min-h-0 flex-col">
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-slate-200/70 p-4">
              {!s || loading ? <span className="text-sm text-ink-mute">Loading…</span> : !orders.length ? <span className="text-sm text-ink-mute">No orders to print.</span> : (
                <div style={{ width: z.w * 3.7795 * scale, height: z.h * 3.7795 * scale }} className="shadow-lg">
                  <div style={{ width: `${z.w}mm`, height: `${z.h}mm`, transform: `scale(${scale})`, transformOrigin: 'top left', background: '#fff', overflow: 'hidden', padding: fixedPage ? 0 : '10mm', boxSizing: 'border-box' }}>
                    <Pages kind={kind} size={size} orders={orders} s={s} title={title} consignment={!!consignment} limit={1} />
                  </div>
                </div>
              )}
            </div>
            <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-white px-4 py-2.5">
              <span className="mr-auto text-xs text-ink-mute">{orders.length ? `${c} ${unitOf(kind, c)} · ${SIZES[size].name}` : ''}</span>
              {kind === 'packing' && orders.length > 0 && <>
                <Button size="sm" onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(packingText(packOrders(orders)))}`, '_blank', 'noopener')}>WhatsApp</Button>
                <Button size="sm" onClick={() => { window.location.href = `mailto:?subject=${encodeURIComponent('Packing list')}&body=${encodeURIComponent(packingText(packOrders(orders)))}`; }}>Email</Button>
              </>}
              <Button onClick={onClose}>Cancel</Button>
              <Button variant="primary" disabled={!s || loading || !orders.length || printing} onClick={() => setPrinting(true)}><PrinterIcon /> Print</Button>
            </footer>
          </div>
        </div>
      </ContentDialog>
      {printing && s && <PrintRoot kind={kind} size={size} orders={orders} s={s} title={title} consignment={!!consignment} onDone={() => setPrinting(false)} />}
    </>
  );
}
const packOrders = (orders: PrintOrder[]) => orders.map((o) => ({ ...o, items: o.items.filter((i) => i.remaining > 0).map((i) => ({ ...i, quantity: i.remaining })) })).filter((o) => o.items.length);

export const PrinterIcon = () => (
  <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M6 7V3h8v4" /><rect x="3" y="7" width="14" height="7" rx="1.5" /><path d="M6 12h8v5H6z" /></svg>
);

// The selection bar's Print menu: this stage's documents, for the ticked orders or (none ticked) the whole tab.
export function PrintMenu({ kinds, onPick, count }: { kinds: DocKind[]; onPick: (k: DocKind) => void; count: number }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <div ref={ref} className="relative">
      <Button size="sm" className="h-8 gap-1.5 px-3" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <PrinterIcon />{kinds.length === 1 ? DOCS[kinds[0]].title : 'Print'}<span className="text-ink-mute" aria-hidden>▾</span></Button>
      {open && (
        <div role="menu" className="absolute right-0 z-30 mt-1 w-72 overflow-hidden rounded-xl border border-line bg-white py-1.5 shadow-xl">
          <p className="px-3 pb-1 pt-0.5 text-[11px] font-semibold uppercase tracking-wider text-ink-mute">{count ? `For the ${count} ticked` : 'For everything in this tab'}</p>
          {kinds.map((k) => (
            <button key={k} type="button" role="menuitem" onClick={() => { setOpen(false); onPick(k); }} className="block w-full px-3 py-1.5 text-left transition hover:bg-slate-50">
              <span className="block text-[13px] font-semibold text-ink">{DOCS[k].title}</span><span className="block text-[11px] leading-snug text-ink-mute">{DOCS[k].hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
