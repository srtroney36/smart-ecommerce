'use client';
// Add to Cart (black) and Buy Now (yellow) on a card. A product with options goes to its page to choose.
import { ShoppingCart } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Product } from '@/lib/api';
import { useCart } from '@/lib/cart';

export function CardActions({ product, soldOut }: { product: Product; soldOut: boolean }) {
  const { add } = useCart();
  const router = useRouter();
  const [busy, setBusy] = useState<'add' | 'buy' | null>(null);
  const single = product.variants.length === 1 ? product.variants[0] : null;
  const base = 'flex flex-1 items-center justify-center gap-x-1.5 rounded-lg px-2 py-2 text-xs font-semibold transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50';
  const go = async (mode: 'add' | 'buy') => {
    if (!single) { router.push(`/products/${product.handle}`); return; }
    if (mode === 'buy') { router.push(`/checkout?variant=${single.id}&qty=1`); return; }
    setBusy('add');
    try { await add(single.id, 1); } finally { setBusy(null); }
  };
  return (
    <div className="mt-2 flex w-full flex-row gap-x-2">
      <button onClick={() => go('add')} disabled={soldOut || !!busy} className={`${base} bg-secondary text-secondary-fg hover:opacity-90`}>
        {busy === 'add' ? <span className="animate-pulse">Adding…</span> : soldOut ? 'Out of stock' : single ? <><ShoppingCart className="h-3.5 w-3.5" />Add to Cart</> : 'Select Options'}
      </button>
      {!soldOut && <button onClick={() => go('buy')} disabled={!!busy} className={`${base} bg-brand text-brand-fg hover:brightness-95`}>{single ? 'Buy Now' : 'Buy Now →'}</button>}
    </div>
  );
}
