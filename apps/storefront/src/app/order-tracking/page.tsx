'use client';
import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { store, taka } from '@/lib/api';

type T = { display_id: number; status: string; fulfillment_status: string; total: number; placed_at: string; confirmed_at: string | null; cancelled_at: string | null; completed_at: string | null;
  order_type: string; production_status: string | null; parcels: { status: string; courier: string; tracking_code: string | null; tracking_url: string | null; shipped_at: string | null; delivered_at: string | null }[] | null;
  items: { title: string; variant_title: string | null; quantity: number }[] };

function Tracker() {
  const params = useSearchParams();
  const [order, setOrder] = useState(params.get('order') ?? '');
  const [phone, setPhone] = useState(params.get('phone') ?? '');
  const [t, setT] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pageDoc, setPageDoc] = useState<{ title: string; content: string } | null>(null);

  useEffect(() => {
    store<{ page: { title: string; content: string } }>('/store/pages/order-tracking')
      .then((r) => setPageDoc(r.page))
      .catch(() => {});
  }, []);

  const lookup = async () => {
    setErr(null);
    try { setT((await store<{ order: T }>(`/store/track?order=${encodeURIComponent(order)}&phone=${encodeURIComponent(phone)}`)).order); } catch (x) { setErr((x as Error).message); setT(null); }
  };
  const look = (e: React.FormEvent) => { e.preventDefault(); void lookup(); };
  // A tracking link from an SMS or chat carries both: open straight on the order.
  useEffect(() => { if (params.get('order') && params.get('phone')) void lookup(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const p = t?.parcels?.[t.parcels.length - 1];
  const steps = t ? [
    { label: 'Order placed', done: true, at: t.placed_at },
    { label: 'Confirmed', done: !!t.confirmed_at, at: t.confirmed_at },
    ...(t.order_type !== 'ready_stock' ? [{ label: 'Being made', done: !!t.production_status, at: null }] : []),
    { label: 'Handed to the courier', done: !!p?.shipped_at || p?.status === 'delivered', at: p?.shipped_at ?? null },
    { label: 'Delivered', done: p?.status === 'delivered' || t.status === 'completed', at: p?.delivered_at ?? t.completed_at },
  ] : [];
  return (
    <div className="mx-auto max-w-2xl px-4 py-12">
      <div className="rounded-3xl border border-line bg-white p-6 shadow-sm sm:p-8">
        <h1 className="text-2xl font-semibold md:text-3xl">{pageDoc?.title || 'Track your order'}</h1>
        <form onSubmit={look} className="mt-6 grid gap-3 sm:grid-cols-[1fr_1fr_auto]">
          <input className="input" placeholder="Order number" required value={order} onChange={(e) => setOrder(e.target.value)} />
          <input className="input" placeholder="Mobile number" required value={phone} onChange={(e) => setPhone(e.target.value)} />
          <button className="btn-primary">Track</button>
        </form>
        {err && <p className="mt-4 text-sm text-red-600">{err}</p>}
        {t && (
          <div className="mt-8 rounded-2xl bg-cream p-6">
            <div className="flex justify-between"><b>Order #{t.display_id}</b><span>{taka(t.total)}</span></div>
            <p className="mt-1 text-sm text-mute">{t.items.map((i) => `${i.quantity} × ${i.title}${i.variant_title ? ` (${i.variant_title})` : ''}`).join(', ')}</p>
            {t.status === 'cancelled' ? <p className="mt-6 text-red-700">This order was cancelled.</p> : (
              <ol className="mt-6 space-y-4">{steps.map((s) => (
                <li key={s.label} className="flex gap-3"><span className={`mt-0.5 flex h-5 w-5 items-center justify-center rounded-full text-xs font-bold ${s.done ? 'bg-brand text-brand-fg' : 'border border-line bg-white'}`}>{s.done ? '✓' : ''}</span>
                  <span><span className={s.done ? '' : 'text-mute'}>{s.label}</span>{s.at && <span className="block text-xs text-mute">{new Date(s.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>}</span></li>))}</ol>
            )}
            {p?.tracking_url && <a href={p.tracking_url} target="_blank" rel="noreferrer" className="btn-outline mt-6">Follow the parcel with {p.courier} ↗</a>}
          </div>
        )}
        {pageDoc?.content && (
          <div className="prose-store mt-8 border-t border-line pt-6">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{pageDoc.content}</ReactMarkdown>
          </div>
        )}
      </div>
    </div>
  );
}

export default function OrderTracking() {
  return <Suspense><Tracker /></Suspense>;
}
