// The invoice a shop sends its customer (a link by SMS or in their chat): view it, print it or save it as a PDF.
// The order's id is unguessable, so the link itself is the key, as for the confirmation page.
import { notFound } from 'next/navigation';
import { maybe, store, taka } from '@/lib/api';
import { PrintButton } from './PrintButton';

export const metadata = { title: 'Invoice', robots: { index: false } };

type Invoice = {
  id: string; display_id: number; status: string; payment_status: string; payment_method: string; placed_at: string | null; created_at: string; promo_code: string | null;
  subtotal: number; shipping_total: number; discount_total: number; total: number; paid_total: number; refunded_total: number; due: number;
  customer_name: string; customer_phone: string; customer_email: string | null; shipping_address: string; shipping_area: string | null; shipping_district: string;
  billing_same_as_shipping: boolean; billing_name: string | null; billing_phone: string | null; billing_address: string | null; billing_area: string | null; billing_district: string | null;
  items: { title: string; variant_title: string | null; sku: string | null; quantity: number; unit_price: number }[];
};
type Store = { name: string; logo_url: string; email: string; address: string; order_phone: string; hotline: string; invoice_phone: string; invoice_email: string; invoice_address: string };

const METHOD: Record<string, string> = { cod: 'Cash on delivery', bkash: 'bKash', sslcommerz: 'Card / online', bank: 'Bank transfer', cash: 'Cash', other: 'Other' };

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const r = await maybe(store<{ invoice: Invoice; store: Store }>(`/store/orders/${encodeURIComponent(id)}/invoice`, { revalidate: false }));
  if (!r) notFound();
  const { invoice: o, store: s } = r;
  const n = (x: number | string) => Number(x);
  const paid = n(o.paid_total) - n(o.refunded_total);
  const place = (a: string | null, area: string | null, d: string | null) => [a, area, d].filter(Boolean).join(', ');
  return (
    <div className="mx-auto max-w-3xl px-4 py-10">
      {/* Only the invoice prints: not the site's header, footer or this bar. */}
      <style>{`@media print {
        @page { size: A4; margin: 12mm; }
        html, body { background: #fff !important; padding: 0 !important; }
        body header, body footer { display: none !important; } /* the site's, not the invoice's */
        main { min-height: 0 !important; }
        body * { visibility: hidden !important; }
        #invoice, #invoice * { visibility: visible !important; }
        #invoice { position: absolute; top: 0; left: 0; width: 100%; padding: 0 !important; border: 0 !important; border-radius: 0 !important; box-shadow: none !important; }
      }`}</style>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-mute">Invoice for order #{o.display_id}</p>
        <PrintButton />
      </div>
      <article id="invoice" className="rounded-2xl border border-line bg-white p-6 text-[14px] text-ink shadow-sm sm:p-10">
        <div className="flex flex-wrap items-start justify-between gap-6 border-b border-line pb-6">
          <div className="flex items-center gap-3">
            {s.logo_url && <img src={s.logo_url} alt="" className="h-12 w-12 rounded-lg object-contain" />}
            <div>
              <div className="text-xl font-bold">{s.name}</div>
              <div className="text-xs leading-5 text-mute">{s.invoice_address || s.address}<br />{[s.invoice_phone || s.order_phone || s.hotline, s.invoice_email || s.email].filter(Boolean).join(' · ')}</div>
            </div>
          </div>
          <div className="text-right">
            <div className="text-2xl font-bold tracking-tight">INVOICE</div>
            <div className="mt-1 text-sm">#{o.display_id}</div>
            <div className="text-xs text-mute">{new Date(o.placed_at ?? o.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</div>
            <div className={`mt-2 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${n(o.due) > 0 ? 'bg-amber-100 text-amber-800' : 'bg-green-100 text-green-800'}`}>{n(o.due) > 0 ? `Due ${taka(o.due)}` : 'Paid'}</div>
          </div>
        </div>
        <section className="grid gap-6 py-6 sm:grid-cols-2">
          <div><div className="text-[11px] font-semibold uppercase tracking-wider text-mute">Billed to</div>
            {o.billing_same_as_shipping ? <div className="mt-1 leading-6"><b>{o.customer_name}</b><br />{o.customer_phone}<br />{place(o.shipping_address, o.shipping_area, o.shipping_district)}</div>
              : <div className="mt-1 leading-6"><b>{o.billing_name || o.customer_name}</b><br />{o.billing_phone || o.customer_phone}<br />{place(o.billing_address, o.billing_area, o.billing_district)}</div>}</div>
          <div><div className="text-[11px] font-semibold uppercase tracking-wider text-mute">Delivered to</div>
            <div className="mt-1 leading-6"><b>{o.customer_name}</b><br />{o.customer_phone}<br />{place(o.shipping_address, o.shipping_area, o.shipping_district)}</div></div>
        </section>
        <table className="w-full border-collapse">
          <thead><tr className="border-y border-line text-left text-[11px] uppercase tracking-wider text-mute">
            <th className="py-2 font-semibold">Item</th><th className="py-2 text-right font-semibold">Qty</th><th className="py-2 text-right font-semibold">Price</th><th className="py-2 text-right font-semibold">Amount</th></tr></thead>
          <tbody>{o.items.map((i, k) => (
            <tr key={k} className="border-b border-line align-top">
              <td className="py-2.5 pr-3">{i.title}{i.variant_title && <span className="text-mute"> · {i.variant_title}</span>}{i.sku && <div className="text-xs text-mute">{i.sku}</div>}</td>
              <td className="py-2.5 text-right tabular-nums">{i.quantity}</td>
              <td className="py-2.5 text-right tabular-nums">{taka(i.unit_price)}</td>
              <td className="py-2.5 text-right tabular-nums">{taka(n(i.unit_price) * i.quantity)}</td>
            </tr>))}</tbody>
        </table>
        <dl className="ml-auto mt-4 w-full max-w-xs space-y-1.5 text-sm">
          <div className="flex justify-between"><dt className="text-mute">Subtotal</dt><dd className="tabular-nums">{taka(o.subtotal)}</dd></div>
          <div className="flex justify-between"><dt className="text-mute">Delivery</dt><dd className="tabular-nums">{taka(o.shipping_total)}</dd></div>
          {n(o.discount_total) > 0 && <div className="flex justify-between"><dt className="text-mute">Discount{o.promo_code ? ` (${o.promo_code})` : ''}</dt><dd className="tabular-nums">−{taka(o.discount_total)}</dd></div>}
          <div className="flex justify-between border-t border-line pt-2 text-base font-bold"><dt>Total</dt><dd className="tabular-nums">{taka(o.total)}</dd></div>
          {paid > 0 && <div className="flex justify-between"><dt className="text-mute">Paid</dt><dd className="tabular-nums">−{taka(paid)}</dd></div>}
          <div className="flex justify-between font-semibold"><dt>{n(o.due) > 0 ? (o.payment_method === 'cod' ? 'To pay on delivery' : 'Due') : 'Balance'}</dt><dd className="tabular-nums">{taka(o.due)}</dd></div>
        </dl>
        <div className="mt-8 border-t border-line pt-4 text-center text-xs text-mute">
          Payment: {METHOD[o.payment_method] ?? o.payment_method} · Thank you for shopping with {s.name}.
        </div>
      </article>
    </div>
  );
}
