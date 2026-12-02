'use client';
// Buno's buy box: price, options, a boxed quantity stepper, then four buttons (Add to Cart, Buy Now, Order on
// WhatsApp, Call for Order), and a delivery panel with the charge for the customer's district.
import { Minus, Phone, Plus, ShoppingCart, Truck, Zap } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { store, taka, type Product } from '@/lib/api';
import { useCart } from '@/lib/cart';
import { useVariantImage } from './VariantImage';

const WhatsAppIcon = ({ className }: { className?: string }) => (
  <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.5 14.4c-.3-.1-1.8-.9-2-1-.3-.1-.5-.1-.7.1-.2.3-.8 1-.9 1.2-.2.2-.3.2-.6.1s-1.3-.5-2.4-1.5c-.9-.8-1.5-1.8-1.7-2.1-.2-.3 0-.5.1-.6l.4-.5.3-.5c.1-.2 0-.4 0-.5l-.9-2.2c-.2-.6-.5-.5-.7-.5h-.6c-.2 0-.5.1-.8.4-.3.3-1 1-1 2.5s1.1 2.9 1.2 3.1c.1.2 2.1 3.2 5.1 4.5.7.3 1.3.5 1.7.6.7.2 1.4.2 1.9.1.6-.1 1.8-.7 2-1.4.2-.7.2-1.3.2-1.4-.1-.1-.3-.2-.6-.3zM12 21.8c-1.8 0-3.5-.5-5-1.4l-.4-.2-3.7 1 1-3.6-.2-.4C2.7 15.6 2.2 13.8 2.2 12 2.2 6.6 6.6 2.2 12 2.2S21.8 6.6 21.8 12 17.4 21.8 12 21.8zM12 0C5.4 0 0 5.4 0 12c0 2.1.6 4.2 1.6 6L0 24l6.2-1.6c1.8 1 3.8 1.5 5.8 1.5 6.6 0 12-5.4 12-12S18.6 0 12 0z" /></svg>
);

export function ProductBuy({ product: p, phone, whatsapp }: { product: Product; phone?: string; whatsapp?: string }) {
  const { add } = useCart();
  const router = useRouter();
  const first = p.variants.find((v) => v.in_stock) ?? p.variants[0];
  const [sel, setSel] = useState<Record<string, string>>(first?.options ?? {});
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const variant = useMemo(() => (p.options.length ? p.variants.find((v) => p.options.every((o) => v.options[o.title] === sel[o.title])) : p.variants[0]) ?? null, [sel, p]);
  // The picked variant's photo, in the gallery.
  const { setImage } = useVariantImage();
  useEffect(() => { if (variant?.image_url) setImage(variant.image_url); }, [variant?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // An option value's photo: the one all its variants share (a colour's), shown on its button.
  const photoOf = (title: string, value: string) => {
    const imgs = p.variants.filter((v) => v.options[title] === value).map((v) => v.image_url);
    return imgs.length && imgs[0] && imgs.every((x) => x === imgs[0]) ? imgs[0] : null;
  };
  const [district, setDistrict] = useState('');
  const [districts, setDistricts] = useState<string[]>([]);
  const [fee, setFee] = useState<{ fee: number; eta: string | null } | null>(null);
  useEffect(() => { store<{ districts: string[] }>('/store/districts').then((r) => setDistricts(r.districts)).catch(() => {}); }, []);
  useEffect(() => {
    if (!district || !variant) { setFee(null); return; }
    store<{ fee: number; eta: string | null }>(`/store/shipping/quote?district=${encodeURIComponent(district)}&quantity=${qty}&subtotal=${variant.price * qty}`).then(setFee).catch(() => setFee(null));
  }, [district, qty, variant]);
  const possible = (title: string, value: string) => p.variants.some((v) => v.in_stock && v.options[title] === value && p.options.every((o) => o.title === title || !sel[o.title] || v.options[o.title] === sel[o.title]));
  const max = variant?.available ?? 99;
  const inStock = !!variant?.in_stock;
  const onSale = !!variant?.compare_at_price && variant.compare_at_price > variant.price;
  const wa = whatsapp?.replace(/\D/g, '').replace(/^0/, '880').replace(/^(?!88)/, '88');
  const waText = encodeURIComponent(`Hi! I'd like to order: ${p.title}${variant && variant.title !== 'Default' ? ` (${variant.title})` : ''} × ${qty}\n${typeof window !== 'undefined' ? window.location.href : ''}`);
  const addToCart = async (then?: 'checkout') => {
    if (!variant) return;
    setErr(null);
    if (then === 'checkout') { router.push(`/checkout?variant=${variant.id}&qty=${qty}`); return; }
    setBusy(true);
    try { await add(variant.id, qty); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div className="mt-5 flex flex-col gap-y-5">
      <div className="flex items-baseline gap-3">
        <span className={`text-2xl font-semibold ${onSale ? 'text-buy-text' : 'text-ink'}`}>{taka(variant?.price ?? 0)}</span>
        {onSale && <><span className="text-base text-mute line-through">{taka(variant!.compare_at_price)}</span>
          <span className="rounded-md bg-red-500 px-2 py-0.5 text-xs font-semibold text-white">-{Math.round((1 - variant!.price / variant!.compare_at_price!) * 100)}%</span></>}
      </div>
      {p.options.map((o) => (
        <div key={o.id}>
          <div className="mb-2 text-sm font-medium text-gray-600">{o.title}: <span className="text-ink">{sel[o.title]}</span></div>
          <div className="flex flex-wrap gap-2">{o.values.map((val) => {
            const photo = photoOf(o.title, val);
            return (
              <button key={val} onClick={() => setSel({ ...sel, [o.title]: val })}
                className={`flex items-center gap-2 rounded-lg border text-sm font-medium transition-colors ${photo ? 'py-1 pl-1 pr-3' : 'px-4 py-2'} ${sel[o.title] === val ? 'border-secondary bg-secondary text-secondary-fg' : 'border-line bg-white hover:border-secondary'} ${possible(o.title, val) ? '' : 'text-gray-400 line-through'}`}>
                {photo && <img src={photo} alt="" className="h-8 w-8 rounded-md object-cover" />}{val}</button>
            );
          })}</div>
        </div>
      ))}
      <div className="flex items-center justify-between">
        <div className="flex items-center">
          <span className="mr-2 text-sm font-medium text-gray-600">Quantity</span>
          <div className="flex items-center overflow-hidden rounded-lg border border-line">
            <button className="flex h-9 w-9 items-center justify-center hover:bg-gray-50 disabled:opacity-40" disabled={qty <= 1} onClick={() => setQty(qty - 1)} aria-label="Less"><Minus className="h-4 w-4" /></button>
            <span className="flex h-9 w-10 select-none items-center justify-center border-x border-line text-sm font-semibold">{qty}</span>
            <button className="flex h-9 w-9 items-center justify-center hover:bg-gray-50 disabled:opacity-40" disabled={qty >= max} onClick={() => setQty(qty + 1)} aria-label="More"><Plus className="h-4 w-4" /></button>
          </div>
        </div>
        <span className="text-sm">
          {!variant ? <span className="text-red-600">Not available</span>
            : p.is_made_to_order ? <span className="font-medium text-amber-700">Made to order</span>
            : !inStock ? <span className="font-medium text-red-600">Out of stock</span>
            : variant.available !== null && variant.available <= 5 ? <span className="font-medium text-amber-700">Only {variant.available} left</span>
            : <span className="font-medium text-brand-ink">In stock</span>}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <button className="btn-dark" disabled={!inStock || busy} onClick={() => addToCart()}><ShoppingCart className="h-4 w-4" />{busy ? <span className="animate-pulse">Adding…</span> : 'Add to Cart'}</button>
        <button className="btn-buy" disabled={!inStock} onClick={() => addToCart('checkout')}><Zap className="h-4 w-4" />Buy Now</button>
        {wa && <a className="btn-whatsapp" href={`https://wa.me/${wa}?text=${waText}`} target="_blank" rel="noopener noreferrer"><WhatsAppIcon className="h-4 w-4" />Order on WhatsApp</a>}
        {phone && <a className="btn-call" href={`tel:${phone.replace(/\s+/g, '')}`}><Phone className="h-4 w-4" />Call for Order</a>}
      </div>
      {err && <p className="text-sm text-red-600">{err}</p>}
      <div className="rounded-xl border border-line bg-cream p-4">
        <div className="mb-2 flex items-center gap-x-2 text-sm font-semibold text-ink"><Truck className="h-5 w-5 text-gray-500" />Delivery</div>
        <select className="input py-2" value={district} onChange={(e) => setDistrict(e.target.value)} aria-label="Your district"><option value="">Choose your district to see the delivery charge</option>{districts.map((d) => <option key={d}>{d}</option>)}</select>
        {fee && <div className="mt-3 flex flex-col gap-1 border-t border-line pt-2 text-sm">
          <div className="flex justify-between"><span className="text-gray-600">Delivery charge</span><span className="font-semibold">{fee.fee ? taka(fee.fee) : 'Free'}</span></div>
          {fee.eta && <div className="flex justify-between"><span className="text-gray-600">Arrives in</span><span className="font-medium">{fee.eta}</span></div>}
        </div>}
        <p className="mt-3 text-xs font-medium leading-relaxed text-brand-ink">✓ Cash on delivery available · check the parcel before you pay</p>
      </div>
    </div>
  );
}
