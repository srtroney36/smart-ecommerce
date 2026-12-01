'use client';
// One page: who and where, how to pay, the exact total with delivery. "Buy now" checks out a single item in a cart
// of its own, so the main cart is left as it was.
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { store, taka, type Settings } from '@/lib/api';
import { customerToken, useCart, type Cart } from '@/lib/cart';

const METHOD_LABEL: Record<string, { t: string; d: string }> = {
  cod: { t: 'Cash on delivery', d: 'Pay the delivery person when the parcel arrives.' },
  sslcommerz: { t: 'Card / mobile banking', d: 'Visa, Mastercard, bKash, Nagad, Rocket via SSLCommerz.' },
  bkash: { t: 'bKash', d: 'Pay now with your bKash account.' },
};

export function Checkout({ checkout }: { checkout: Settings['checkout'] }) {
  const params = useSearchParams();
  const router = useRouter();
  const main = useCart();
  const buyVariant = params.get('variant');
  const failedOrder = params.get('payment') === 'failed' ? params.get('order') : null;
  const [solo, setSolo] = useState<Cart | null>(null);
  const cart = buyVariant ? solo : main.cart;
  const methods = Object.entries(checkout.methods).filter(([, on]) => on).map(([k]) => k);
  const [f, setF] = useState({ name: '', phone: '', email: '', address: '', area: '', district: '', note: '', promo: '', payment_method: methods[0] ?? 'cod' });
  const [districts, setDistricts] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => { store<{ districts: string[] }>('/store/districts').then((r) => setDistricts(r.districts)).catch(() => {}); }, []);
  // Buy now: a fresh cart holding just this item.
  useEffect(() => {
    if (!buyVariant) return;
    (async () => {
      const c = await store<{ cart: Cart }>('/store/carts', { method: 'POST', body: {}, token: customerToken() });
      const r = await store<{ cart: Cart }>(`/store/carts/${c.cart.id}/items`, { body: { variant_id: buyVariant, quantity: Number(params.get('qty') ?? 1) || 1 } });
      setSolo(r.cart);
    })().catch((e) => setErr(e.message));
  }, [buyVariant]);
  // Signed-in customers: fill in what we know.
  useEffect(() => {
    const token = customerToken();
    if (!token) return;
    store<{ customer: { name: string; phone: string | null; email: string | null; addresses: { name: string; phone: string; address: string; area: string | null; district: string; is_default: boolean }[] } }>('/store/me', { token })
      .then(({ customer: c }) => {
        const a = c.addresses.find((x) => x.is_default) ?? c.addresses[0];
        setF((x) => ({ ...x, name: x.name || a?.name || c.name, phone: x.phone || a?.phone || c.phone || '', email: x.email || c.email || '', address: x.address || a?.address || '', area: x.area || a?.area || '', district: x.district || a?.district || '' }));
      }).catch(() => {});
  }, []);

  const patch = async (b: Record<string, unknown>) => {
    if (!cart) return;
    try {
      if (buyVariant) setSolo((await store<{ cart: Cart }>(`/store/carts/${cart.id}`, { body: b, token: customerToken() })).cart);
      else await main.patch(b);
    } catch (e) { setErr((e as Error).message); }
  };
  // The district decides the delivery charge: price it as soon as it is chosen.
  useEffect(() => { if (f.district && cart) void patch({ district: f.district }); }, [f.district, cart?.id]);

  const place = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cart) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await store<{ order: { id: string }; payment: { redirect_url: string } | null }>(`/store/carts/${cart.id}/complete`, {
        body: { name: f.name, phone: f.phone, email: f.email || undefined, address: f.address, area: f.area || undefined, district: f.district, note: f.note || undefined,
          promo_code: cart.promo_code ?? undefined, payment_method: f.payment_method }, token: customerToken(),
      });
      if (!buyVariant) main.reset();
      sessionStorage.setItem(`order_phone_${r.order.id}`, f.phone);
      if (r.payment) window.location.href = r.payment.redirect_url;
      else router.push(`/order/${r.order.id}/confirmed`);
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };

  if (failedOrder) return <PaymentFailed orderId={failedOrder} methods={methods} />;
  if (!cart) return <div className="py-24 text-center text-mute">{err ?? 'Loading…'}</div>;
  if (!cart.items.length) return <div className="py-24 text-center"><p className="text-mute">Your cart is empty.</p><Link href="/store" className="btn-primary mt-6">Continue shopping</Link></div>;
  const problems = cart.items.filter((i) => i.problem);
  return (
    <form onSubmit={place} className="mx-auto grid max-w-6xl gap-10 px-4 py-10 lg:grid-cols-[1fr_400px]">
      <div className="space-y-8">
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Delivery details</h2>
          <input className="input" placeholder="Full name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoComplete="name" />
          <input className="input" placeholder="Mobile number (01XXXXXXXXX)" required inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} autoComplete="tel" />
          {checkout.ask_email && <input className="input" type="email" placeholder="Email (for the receipt)" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} autoComplete="email" />}
          <textarea className="input min-h-[80px]" placeholder="Full address: house, road, area" required value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} autoComplete="street-address" />
          <div className="grid gap-3 sm:grid-cols-2">
            <input className="input" placeholder="Area / thana" value={f.area} onChange={(e) => setF({ ...f, area: e.target.value })} />
            <select className="input" required value={f.district} onChange={(e) => setF({ ...f, district: e.target.value })}><option value="">District</option>{districts.map((d) => <option key={d}>{d}</option>)}</select>
          </div>
          <input className="input" placeholder="Note for the shop (optional)" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Payment</h2>
          {methods.map((m) => (
            <label key={m} className={`flex cursor-pointer gap-3 rounded-2xl border p-4 ${f.payment_method === m ? 'border-ink' : 'border-line'}`}>
              <input type="radio" name="pay" className="mt-1 accent-current" checked={f.payment_method === m} onChange={() => setF({ ...f, payment_method: m })} />
              <span><span className="block font-medium">{METHOD_LABEL[m]?.t ?? m}</span><span className="text-sm text-mute">{METHOD_LABEL[m]?.d}</span></span>
            </label>
          ))}
        </section>
      </div>
      <aside className="h-fit space-y-4 rounded-3xl bg-cream p-6 lg:sticky lg:top-24">
        <h2 className="text-lg font-semibold">Your order</h2>
        <div className="space-y-3">{cart.items.map((i) => (
          <div key={i.id} className="flex gap-3 text-sm">
            <div className="relative h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-white">{i.thumbnail && <img src={i.thumbnail} alt="" className="h-full w-full object-cover" />}
              <span className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full bg-ink text-[11px] text-white">{i.quantity}</span></div>
            <div className="flex-1">{i.title}{i.variant_title && <div className="text-xs text-mute">{i.variant_title}</div>}{i.problem && <div className="text-xs text-red-600">{i.problem === 'low_stock' ? `Only ${i.available} left` : 'No longer available'}</div>}</div>
            <div>{taka(i.price * i.quantity)}</div>
          </div>
        ))}</div>
        <div className="flex gap-2"><input className="input" placeholder="Promo code" value={f.promo} onChange={(e) => setF({ ...f, promo: e.target.value })} />
          <button type="button" className="btn-outline" onClick={() => patch({ promo_code: f.promo || null })}>Apply</button></div>
        {cart.promo_error && <p className="text-xs text-red-600">{cart.promo_error}</p>}
        <dl className="space-y-1.5 border-t border-line pt-4 text-sm">
          <div className="flex justify-between"><dt>Subtotal</dt><dd>{taka(cart.subtotal)}</dd></div>
          <div className="flex justify-between"><dt>Delivery</dt><dd>{cart.shipping_total === null ? <span className="text-mute">choose district</span> : cart.shipping_total ? taka(cart.shipping_total) : 'Free'}</dd></div>
          {cart.discount_total > 0 && <div className="flex justify-between text-emerald-700"><dt>Discount{cart.promo_code ? ` (${cart.promo_code})` : ''}</dt><dd>−{taka(cart.discount_total)}</dd></div>}
          <div className="flex justify-between pt-2 text-lg font-medium"><dt>Total</dt><dd>{taka(cart.total)}</dd></div>
        </dl>
        {err && <p className="rounded-xl bg-red-50 p-3 text-sm text-red-700">{err}</p>}
        <button className="btn-primary w-full py-3.5" disabled={busy || !!problems.length || cart.shipping_total === null}>{busy ? 'Placing your order…' : f.payment_method === 'cod' ? 'Place order' : 'Continue to payment'}</button>
        {checkout.note && <p className="text-center text-xs text-mute">{checkout.note}</p>}
      </aside>
    </form>
  );
}

function PaymentFailed({ orderId, methods }: { orderId: string; methods: string[] }) {
  const router = useRouter();
  const [phone, setPhone] = useState(() => (typeof window !== 'undefined' ? sessionStorage.getItem(`order_phone_${orderId}`) ?? '' : ''));
  const [err, setErr] = useState<string | null>(null);
  const retry = async (method: string) => {
    setErr(null);
    try {
      const r = await store<{ payment: { redirect_url: string } | null }>(`/store/orders/${orderId}/pay`, { body: { method, phone } });
      if (r.payment) window.location.href = r.payment.redirect_url; else router.push(`/order/${orderId}/confirmed`);
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="mx-auto max-w-md space-y-4 px-4 py-20 text-center">
      <h1 className="text-2xl font-semibold md:text-3xl">The payment didn't go through</h1>
      <p className="text-mute">Your order is saved for a little while. Try again, or pay when it arrives.</p>
      <input className="input" placeholder="The mobile number you ordered with" value={phone} onChange={(e) => setPhone(e.target.value)} />
      <div className="flex flex-wrap justify-center gap-2">{methods.map((m) => <button key={m} className={m === 'cod' ? 'btn-primary' : 'btn-outline'} onClick={() => retry(m)}>{m === 'cod' ? 'Cash on delivery instead' : `Try ${METHOD_LABEL[m]?.t ?? m} again`}</button>)}</div>
      {err && <p className="text-sm text-red-600">{err}</p>}
    </div>
  );
}
