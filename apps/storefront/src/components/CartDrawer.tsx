'use client';
import Link from 'next/link';
import { taka } from '@/lib/api';
import { useCart } from '@/lib/cart';

export function CartDrawer() {
  const { cart, open, setOpen, update, busy } = useCart();
  if (!open) return null;
  const items = cart?.items ?? [];
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/30" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <aside className="flex h-full w-full max-w-md flex-col bg-white shadow-xl">
        <header className="flex items-center justify-between border-b border-line px-5 py-4"><h2 className="text-lg font-semibold">Your cart</h2><button onClick={() => setOpen(false)} aria-label="Close">✕</button></header>
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {!items.length && <p className="py-16 text-center text-sm text-mute">Your cart is empty.</p>}
          {items.map((i) => (
            <div key={i.id} className="flex gap-3">
              <Link href={`/products/${i.handle}`} onClick={() => setOpen(false)} className="h-20 w-20 shrink-0 overflow-hidden rounded-lg bg-cream">{i.thumbnail && <img src={i.thumbnail} alt="" className="h-full w-full object-cover" />}</Link>
              <div className="flex-1 text-sm">
                <div>{i.title}</div>{i.variant_title && <div className="text-xs text-mute">{i.variant_title}</div>}
                {i.problem === 'low_stock' && <div className="text-xs text-red-600">Only {i.available} left</div>}
                {i.problem === 'unavailable' && <div className="text-xs text-red-600">No longer available</div>}
                <div className="mt-2 flex items-center gap-2">
                  <div className="flex items-center rounded-full border border-line">
                    <button className="px-2.5 py-1" disabled={busy} onClick={() => update(i.id, i.quantity - 1)} aria-label="Less">−</button>
                    <span className="w-6 text-center">{i.quantity}</span>
                    <button className="px-2.5 py-1" disabled={busy} onClick={() => update(i.id, i.quantity + 1)} aria-label="More">+</button>
                  </div>
                  <button className="text-xs text-mute underline" onClick={() => update(i.id, 0)}>Remove</button>
                </div>
              </div>
              <div className="text-sm font-medium">{taka(i.price * i.quantity)}</div>
            </div>
          ))}
        </div>
        {items.length > 0 && <footer className="space-y-3 border-t border-line p-5">
          <div className="flex justify-between text-sm"><span>Subtotal</span><span className="font-medium">{taka(cart!.subtotal)}</span></div>
          <p className="text-xs text-mute">Delivery is calculated at checkout.</p>
          <Link href="/checkout" onClick={() => setOpen(false)} className="btn-primary w-full">Checkout</Link>
        </footer>}
      </aside>
    </div>
  );
}
