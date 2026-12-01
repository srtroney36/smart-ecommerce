'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useCart } from '@/lib/cart';

export function AddToCartButton({ variantId, quantity = 1, buyNow, small, disabled }: { variantId: string; quantity?: number; buyNow?: boolean; small?: boolean; disabled?: boolean }) {
  const { add } = useCart();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      if (buyNow) router.push(`/checkout?variant=${variantId}&qty=${quantity}`);
      else await add(variantId, quantity);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div>
      <button onClick={go} disabled={busy || disabled} className={`${buyNow ? 'btn-primary' : small ? 'btn-outline' : 'btn-primary'} ${small ? 'mt-2 w-full py-2 text-xs' : 'w-full'}`}>
        {busy ? '…' : buyNow ? 'Buy now' : 'Add to cart'}
      </button>
      {err && <p className="mt-1 text-xs text-red-600">{err}</p>}
    </div>
  );
}
