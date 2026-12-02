// Find a product and pick a variant, showing price and what is left on the shelf.
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../lib/api.ts';
import { taka } from '../lib/format.ts';
import { Input } from './ui.tsx';

export type PickedVariant = { variant_id: string; title: string; variant_title: string | null; price: number; available: number | null; thumbnail: string | null; handle: string };
type P = { id: string; title: string; handle: string; thumbnail: string | null; status: string; is_made_to_order: boolean;
  variants: { id: string; title: string; price: number; sku: string | null; available: number | null }[] };

export type PickedCustom = { title: string; price: number; image_url: string | null };

// onPickCustom: the shop's custom pieces (Products → Custom pieces) are offered too, under the products.
export function ProductPicker({ onPick, onPickCustom, placeholder = 'Search products by name or SKU…' }: { onPick: (v: PickedVariant) => void; onPickCustom?: (c: PickedCustom) => void; placeholder?: string }) {
  const [q, setQ] = useState('');
  const r = useQuery({ queryKey: ['picker', q], queryFn: () => api<{ products: P[] }>('/admin/products', { query: { q, limit: 8 } }), enabled: q.length >= 1 });
  const custom = useQuery({ queryKey: ['custom-items', 'pick', q], queryFn: () => api<{ items: (PickedCustom & { id: string; orders: number })[] }>('/admin/custom-items', { query: { q, limit: 5 } }),
    enabled: !!onPickCustom && q.trim().length >= 1 });
  const pieces = onPickCustom ? custom.data?.items ?? [] : [];
  return (
    <div className="relative">
      <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} />
      {q && r.data && (
        <div className="absolute z-20 mt-1 max-h-80 w-full overflow-y-auto rounded-lg border border-line bg-white shadow-lg">
          {!r.data.products.length && !pieces.length && <div className="p-3 text-sm text-ink-mute">No products found</div>}
          {r.data.products.flatMap((p) => p.variants.map((v) => (
            <button key={v.id} type="button" className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-slate-50"
              onClick={() => { onPick({ variant_id: v.id, title: p.title, variant_title: v.title === 'Default' ? null : v.title, price: v.price, available: v.available, thumbnail: p.thumbnail, handle: p.handle }); setQ(''); }}>
              {p.thumbnail ? <img src={p.thumbnail} alt="" className="h-8 w-8 rounded object-cover" /> : <span className="h-8 w-8 rounded bg-slate-100" />}
              <span className="flex-1"><span className="block">{p.title}{v.title !== 'Default' && <span className="text-ink-mute"> · {v.title}</span>}</span>
                <span className="text-xs text-ink-mute">{v.sku ?? ''} {p.status !== 'published' && `· ${p.status}`}</span></span>
              <span className="text-right"><span className="block tabular-nums">{taka(v.price)}</span>
                <span className={`text-xs ${v.available !== null && v.available <= 0 ? 'text-red-600' : 'text-ink-mute'}`}>{p.is_made_to_order ? 'made to order' : v.available === null ? 'not tracked' : `${v.available} left`}</span></span>
            </button>
          )))}
          {pieces.length > 0 && <div className="border-t border-line bg-purple-50/40 px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-purple-700">Custom pieces</div>}
          {pieces.map((c) => (
            <button key={c.id} type="button" className="flex w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-purple-50/60"
              onClick={() => { onPickCustom!({ title: c.title, price: c.price, image_url: c.image_url }); setQ(''); }}>
              {c.image_url ? <img src={c.image_url} alt="" className="h-8 w-8 rounded object-cover" /> : <span className="flex h-8 w-8 items-center justify-center rounded bg-purple-50 text-purple-500" aria-hidden>✂</span>}
              <span className="flex-1"><span className="block">{c.title}</span><span className="text-xs text-ink-mute">custom · made for the order{c.orders ? ` · ordered ${c.orders}×` : ''}</span></span>
              <span className="tabular-nums">{taka(c.price)}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
