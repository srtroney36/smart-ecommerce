import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PurchaseTracker } from '@/components/PurchaseTracker';
import { maybe, store, taka } from '@/lib/api';

export const metadata = { title: 'Thank you', robots: { index: false } };

type O = { id: string; display_id: number; status: string; payment_method: string; payment_status: string; subtotal: number; shipping_total: number; discount_total: number; total: number; paid_total: number;
  customer_name: string; shipping_district: string; items: { title: string; variant_title: string | null; quantity: number; unit_price: number; thumbnail: string | null }[] };

export default async function Confirmed({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const r = await maybe(store<{ order: O }>(`/store/orders/${encodeURIComponent(id)}`, { revalidate: false }));
  if (!r) notFound();
  const o = r.order;
  const waiting = o.status === 'draft';
  return (
    <div className="mx-auto max-w-2xl px-4 py-16">
      {!waiting && <PurchaseTracker id={o.id} value={o.total} />}
      <div className="text-center">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-brand text-2xl font-bold text-brand-fg shadow-sm">✓</div>
        <h1 className="mt-4 text-2xl font-semibold md:text-3xl">{waiting ? 'Waiting for your payment' : `Thank you, ${o.customer_name.split(' ')[0]}!`}</h1>
        <p className="mt-2 text-mute">{waiting ? 'We will confirm your order as soon as the payment comes through.' : `Your order #${o.display_id} is placed. We'll call you to confirm it shortly.`}</p>
      </div>
      <div className="mt-10 rounded-3xl bg-cream p-6">
        <div className="mb-4 flex justify-between text-sm"><span>Order #{o.display_id}</span><span className="text-mute">{o.payment_method === 'cod' ? 'Cash on delivery' : o.payment_status === 'paid' ? 'Paid online' : 'Online payment'}</span></div>
        <div className="space-y-3">{o.items.map((i, k) => (
          <div key={k} className="flex items-center gap-3 text-sm">{i.thumbnail && <img src={i.thumbnail} alt="" className="h-12 w-12 rounded-lg object-cover" />}
            <span className="flex-1">{i.title}{i.variant_title ? ` · ${i.variant_title}` : ''} × {i.quantity}</span><span>{taka(i.unit_price * i.quantity)}</span></div>))}</div>
        <dl className="mt-4 space-y-1 border-t border-line pt-4 text-sm">
          <div className="flex justify-between"><dt>Delivery to {o.shipping_district}</dt><dd>{taka(o.shipping_total)}</dd></div>
          {o.discount_total > 0 && <div className="flex justify-between"><dt>Discount</dt><dd>−{taka(o.discount_total)}</dd></div>}
          <div className="flex justify-between text-base font-medium"><dt>Total</dt><dd>{taka(o.total)}</dd></div>
          {o.paid_total > 0 && o.paid_total < o.total && <div className="flex justify-between text-mute"><dt>To pay on delivery</dt><dd>{taka(o.total - o.paid_total)}</dd></div>}
        </dl>
      </div>
      <div className="mt-8 flex justify-center gap-3"><Link href="/store" className="btn-outline">Keep shopping</Link><Link href={`/order-tracking?order=${o.display_id}`} className="btn-primary">Track this order</Link></div>
    </div>
  );
}
