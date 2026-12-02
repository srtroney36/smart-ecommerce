// The two ways to look at the products: a list, each product with its variants right under it (open or folded), or
// a grid of cards. Both show the same: photo, name, status, price, stock, and where it's filed. Clicking opens it.
import { useEffect, useState, type MouseEvent } from 'react';
import { FitGrid } from '../../components/FitGrid.tsx';
import { clsx } from '../../components/ui.tsx';
import { taka } from '../../lib/format.ts';
import type { CardCols } from '../orders/OrderViews.tsx';

export type PVariant = { id: string; title: string; sku: string | null; barcode: string | null; options: Record<string, string>; price: number; compare_at_price: number | null;
  manage_inventory: boolean; allow_backorder: boolean; stock_on_hand: number; stock_reserved: number; low_stock_threshold: number; image_url: string | null };
export type PRow = { id: string; title: string; subtitle: string | null; status: 'published' | 'draft' | 'archived'; thumbnail: string | null; is_made_to_order: boolean; is_featured: boolean;
  categories: { id: string; name: string }[]; collection: { id: string; title: string } | null; brand: { id: string; name: string; logo_url: string | null } | null;
  options: { title: string; values: string[] }[]; variants: PVariant[] };

// ---------------------------------------------------------------- remembered on this computer

export type PView = 'list' | 'cards';
export function useProductView(): [PView, (v: PView) => void] {
  const [view, setView] = useState<PView>(() => (localStorage.getItem('products.view') === 'cards' ? 'cards' : 'list'));
  useEffect(() => { localStorage.setItem('products.view', view); }, [view]);
  return [view, setView];
}
export function useProductCols(): [CardCols, () => void] {
  const [cols, setCols] = useState<CardCols>(() => {
    const saved = Number(localStorage.getItem('products.cardCols'));
    return saved === 3 || saved === 4 || saved === 5 ? saved : window.innerWidth >= 1800 ? 5 : 4;
  });
  useEffect(() => { localStorage.setItem('products.cardCols', String(cols)); }, [cols]);
  return [cols, () => setCols((c) => (c === 5 ? 3 : ((c + 1) as CardCols)))];
}
// Variants shown under their product in the list (each product can be folded on its own).
export function useShowVariants(): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(() => localStorage.getItem('products.variants') !== '0');
  useEffect(() => { localStorage.setItem('products.variants', on ? '1' : '0'); }, [on]);
  return [on, setOn];
}

// ---------------------------------------------------------------- what a product's numbers say

const free = (v: PVariant) => Math.max(0, v.stock_on_hand - v.stock_reserved);
export type StockSay = { kind: 'made' | 'untracked' | 'tracked'; free: number; on: number; low: boolean; out: boolean };
export function stockOf(p: PRow): StockSay {
  if (p.is_made_to_order) return { kind: 'made', free: 0, on: 0, low: false, out: false };
  const tracked = p.variants.filter((v) => v.manage_inventory && !v.allow_backorder);
  if (!tracked.length) return { kind: 'untracked', free: 0, on: 0, low: false, out: false };
  const f = tracked.reduce((n, v) => n + free(v), 0);
  const sellable = p.variants.some((v) => !v.manage_inventory || v.allow_backorder || free(v) > 0);
  return { kind: 'tracked', free: f, on: tracked.reduce((n, v) => n + v.stock_on_hand, 0), low: tracked.some((v) => free(v) <= v.low_stock_threshold), out: !sellable };
}
const priceText = (p: PRow) => {
  const ps = p.variants.map((v) => Number(v.price));
  if (!ps.length) return '—';
  const lo = Math.min(...ps), hi = Math.max(...ps);
  return lo === hi ? taka(lo) : `${taka(lo)} – ${taka(hi)}`;
};
const onSale = (p: PRow) => p.variants.some((v) => v.compare_at_price !== null && Number(v.compare_at_price) > Number(v.price));

export const STATUS: Record<PRow['status'], { label: string; pill: string; dot: string }> = {
  published: { label: 'Live', pill: 'bg-[#EAF9D6] text-[#2F5B06]', dot: 'bg-[#5DA70C]' },
  draft: { label: 'Draft', pill: 'bg-slate-100 text-slate-600', dot: 'bg-slate-400' },
  archived: { label: 'Archived', pill: 'bg-amber-50 text-amber-800', dot: 'bg-amber-500' },
};
function StatusPill({ s }: { s: PRow['status'] }) {
  const x = STATUS[s];
  return <span className={clsx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', x.pill)}><span className={clsx('h-1.5 w-1.5 rounded-full', x.dot)} />{x.label}</span>;
}

function StockText({ p }: { p: PRow }) {
  const s = stockOf(p);
  if (s.kind === 'made') return <span className="text-xs font-medium text-purple-700">Made to order</span>;
  if (s.kind === 'untracked') return <span className="text-xs text-ink-mute">Not tracked</span>;
  return (
    <span className="block leading-tight">
      <span className={clsx('block text-sm font-semibold tabular-nums', s.out ? 'text-red-600' : s.low ? 'text-amber-700' : 'text-ink')}>{s.out ? 'Out of stock' : `${s.free} in stock`}</span>
      {s.low && !s.out && <span className="block text-[11px] font-medium text-amber-700">Low</span>}
      {s.on > s.free && <span className="block text-[11px] text-ink-mute">{s.on - s.free} held</span>}
    </span>
  );
}
function VStock({ v, made }: { v: PVariant; made: boolean }) {
  if (made) return <span className="text-[11px] text-ink-faint">—</span>;
  if (!v.manage_inventory) return <span className="text-[11px] text-ink-mute">Not tracked</span>;
  const f = free(v);
  return (
    <span className={clsx('text-[13px] font-medium tabular-nums', f <= 0 && !v.allow_backorder ? 'text-red-600' : f <= v.low_stock_threshold ? 'text-amber-700' : 'text-ink-soft')}>
      {f}{v.stock_reserved ? <span className="ml-1 text-[11px] font-normal text-ink-faint">({v.stock_on_hand} on hand)</span> : null}{f <= 0 && v.allow_backorder ? <span className="ml-1 text-[11px] font-normal text-ink-mute">backorder</span> : null}
    </span>
  );
}

const COLOUR = /^colou?r$|^shade$/i;
const swatch = (value: string) => (typeof CSS !== 'undefined' && CSS.supports('color', value.replace(/\s+/g, '').toLowerCase()) ? value.replace(/\s+/g, '').toLowerCase() : null);
function OptionChips({ p, v }: { p: PRow; v: PVariant }) {
  return (
    <span className="flex flex-wrap gap-1">
      {p.options.map((o) => {
        const val = v.options[o.title];
        const sw = COLOUR.test(o.title) && val ? swatch(val) : null;
        return <span key={o.title} title={o.title} className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-px text-[12px] font-medium text-ink">
          {sw && <span className="h-2.5 w-2.5 rounded-full border border-black/10" style={{ background: sw }} aria-hidden />}{val ?? '—'}</span>;
      })}
    </span>
  );
}

function Thumb({ src, size = 'h-11 w-11', className }: { src: string | null; size?: string; className?: string }) {
  return src ? <img src={src} alt="" className={clsx('shrink-0 rounded-lg border border-line object-cover', size, className)} />
    : <span className={clsx('flex shrink-0 items-center justify-center rounded-lg border border-dashed border-slate-300 bg-slate-50 text-ink-faint', size, className)} aria-hidden>
      <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><rect x="3" y="4" width="14" height="12" rx="2" /><path d="m17 13-4-4-7 7" /></svg></span>;
}

function Filed({ p }: { p: PRow }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1 text-xs">
      {p.categories.slice(0, 2).map((c) => <span key={c.id} className="truncate rounded-md bg-sky-50 px-1.5 py-px font-medium text-sky-800">{c.name}</span>)}
      {p.categories.length > 2 && <span className="text-ink-faint">+{p.categories.length - 2}</span>}
      {p.collection && <span className="truncate rounded-md bg-purple-50 px-1.5 py-px font-medium text-purple-700">{p.collection.title}</span>}
      {p.brand && <span className="truncate text-ink-mute">{p.brand.name}</span>}
      {!p.categories.length && !p.collection && !p.brand && <span className="text-ink-faint">—</span>}
    </span>
  );
}

// ---------------------------------------------------------------- the list

const EDGE = 'px-4 md:px-8';
// (Written out whole, both ways: the stylesheet only has classes it can see in the source.)
const COLS = 'grid-cols-[minmax(0,2.4fr)_5.5rem_minmax(0,1.1fr)_7.5rem_7.5rem_minmax(0,1.3fr)]';
const ROW = 'grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,2.4fr)_5.5rem_minmax(0,1.1fr)_7.5rem_7.5rem_minmax(0,1.3fr)]';
const stop = (e: MouseEvent) => e.stopPropagation();

export function ProductListHeader({ showVariants, setShowVariants, anyVariants }: { showVariants: boolean; setShowVariants: (v: boolean) => void; anyVariants: boolean }) {
  return (
    <div className="hidden shrink-0 border-y border-line bg-[#F3F2ED] [scrollbar-gutter:stable] lg:block">
      <div className={clsx('grid items-center gap-x-4 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-ink-mute', EDGE, COLS)}>
        <span className="flex items-center gap-2">Product
          {anyVariants && <button type="button" onClick={() => setShowVariants(!showVariants)} className="rounded-md px-1.5 py-0.5 font-semibold normal-case tracking-normal text-ink-soft hover:bg-white/70 hover:text-ink">
            {showVariants ? '▾ Fold variants' : '▸ Show variants'}</button>}</span>
        <span>Status</span><span>SKU · variants</span><span>Price</span><span>Stock</span><span>Filed under</span>
      </div>
    </div>
  );
}

export function ProductList({ products, onOpen, showVariants }: { products: PRow[]; onOpen: (id: string) => void; showVariants: boolean }) {
  const [fold, setFold] = useState<Record<string, boolean>>({});
  return (
    <div className="divide-y divide-line bg-white">
      {products.map((p) => {
        const many = p.options.length > 0 && p.variants.length > 0;
        const openV = many && (fold[p.id] ?? showVariants);
        const one = p.variants[0];
        return (
          <div key={p.id}>
            {/* The product */}
            <div onClick={() => onOpen(p.id)} className={clsx('group grid cursor-pointer items-center gap-x-4 gap-y-2 py-3 transition hover:bg-slate-50', EDGE,
              ROW)}>
              <span className="flex min-w-0 items-center gap-3">
                <Thumb src={p.thumbnail} />
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[15px] font-semibold leading-tight text-ink group-hover:text-brand-dark">{p.title}</span>
                    {p.is_featured && <span title="Featured" className="shrink-0 text-[13px] text-amber-500">★</span>}
                  </span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-xs text-ink-mute">
                    {many ? (
                      <button type="button" onClick={(e) => { stop(e); setFold({ ...fold, [p.id]: !openV }); }} aria-expanded={openV}
                        className="inline-flex items-center gap-1 rounded-md px-1 py-px font-medium text-ink-soft hover:bg-slate-200/70 hover:text-ink">
                        <svg viewBox="0 0 20 20" className={clsx('h-3 w-3 transition-transform', openV && 'rotate-90')} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="m8 5 5 5-5 5" /></svg>
                        {p.variants.length} variants
                      </button>
                    ) : <span>Single product</span>}
                    {many && <span className="truncate">· {p.options.map((o) => `${o.values.length} ${o.title.toLowerCase()}${o.values.length === 1 ? '' : 's'}`).join(' × ')}</span>}
                  </span>
                </span>
              </span>
              <span className="hidden lg:block"><StatusPill s={p.status} /></span>
              <span className="hidden min-w-0 lg:block">
                {many ? <span className="block truncate font-mono text-[12px] text-ink-mute">{p.variants[0].sku ?? '—'}{p.variants.length > 1 ? ' …' : ''}</span>
                  : <span className="block min-w-0"><span className="block truncate font-mono text-[12px] text-ink-soft">{one?.sku ?? '—'}</span>
                    {one?.barcode && <span className="block truncate font-mono text-[11px] text-ink-faint">{one.barcode}</span>}</span>}
              </span>
              <span className="text-right lg:text-left">
                <span className="block font-semibold tabular-nums text-ink">{priceText(p)}</span>
                {onSale(p) && <span className="block text-[11px] font-medium text-[#3F7A0A]">On sale</span>}
                <span className="mt-0.5 block lg:hidden"><StockText p={p} /></span>
              </span>
              <span className="hidden lg:block"><StockText p={p} /></span>
              <span className="hidden min-w-0 lg:block"><Filed p={p} /></span>
            </div>
            {/* Its variants, under it */}
            {openV && (
              <div className="bg-slate-50/50 pb-1.5">
                {p.variants.map((v, i) => (
                  <div key={v.id} onClick={() => onOpen(p.id)}
                    className={clsx('group/v relative grid cursor-pointer items-center gap-x-4 py-1.5 transition hover:bg-slate-100/80', EDGE, ROW)}>
                    <span className="flex min-w-0 items-center gap-2.5 pl-[1.6rem]">
                      {/* the branch from the product to its variant */}
                      <span aria-hidden className={clsx('absolute w-3 border-l-2 border-b-2 border-slate-200 rounded-bl-md', 'left-[calc(1rem+1.35rem)] md:left-[calc(2rem+1.35rem)]', i === 0 ? '-top-1.5 h-[calc(50%+0.375rem)]' : 'top-0 h-1/2')} />
                      {i < p.variants.length - 1 && <span aria-hidden className="absolute bottom-0 top-1/2 left-[calc(1rem+1.35rem)] border-l-2 border-slate-200 md:left-[calc(2rem+1.35rem)]" />}
                      <Thumb src={v.image_url} size="h-8 w-8" className={v.image_url ? '' : 'opacity-60'} />
                      <OptionChips p={p} v={v} />
                    </span>
                    <span className="hidden lg:block" />
                    <span className="hidden min-w-0 lg:block"><span className="block truncate font-mono text-[12px] text-ink-soft">{v.sku ?? '—'}</span>
                      {v.barcode && <span className="block truncate font-mono text-[11px] text-ink-faint">{v.barcode}</span>}</span>
                    <span className="text-right text-[13px] tabular-nums text-ink-soft lg:text-left">{taka(v.price)}
                      {v.compare_at_price !== null && Number(v.compare_at_price) > Number(v.price) && <span className="ml-1 text-[11px] text-ink-faint line-through">{taka(v.compare_at_price)}</span>}</span>
                    <span className="hidden lg:block"><VStock v={v} made={p.is_made_to_order} /></span>
                    <span className="hidden lg:block" />
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- the cards

const CARD_COLS: Record<CardCols, string> = { 3: 'lg:grid-cols-3', 4: 'lg:grid-cols-3 xl:grid-cols-4', 5: 'lg:grid-cols-3 xl:grid-cols-5' };

export function ProductCards({ products, onOpen, cols }: { products: PRow[]; onOpen: (id: string) => void; cols: CardCols }) {
  return (
    // Narrower cards (more columns): their contents drawn a little smaller, so they stay short.
    <FitGrid className={clsx('grid grid-cols-2 gap-3 sm:grid-cols-3', CARD_COLS[cols])}>
      {products.map((p) => {
        const s = stockOf(p);
        const first = p.options[0];
        return (
          <div key={p.id} onClick={() => onOpen(p.id)}
            className="group relative flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-xl border border-line bg-white shadow-sm transition hover:-translate-y-px hover:border-slate-300 hover:shadow-md">
            <div className="relative aspect-[4/3] bg-slate-50">
              {p.thumbnail ? <img src={p.thumbnail} alt="" className="h-full w-full object-cover" />
                : <span className="flex h-full items-center justify-center text-ink-faint"><svg viewBox="0 0 20 20" className="h-8 w-8" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden><rect x="3" y="4" width="14" height="12" rx="2" /><path d="m17 13-4-4-7 7" /></svg></span>}
              <span className="absolute left-2 top-2"><StatusPill s={p.status} /></span>
              {p.is_featured && <span className="absolute right-2 top-2 rounded-full bg-white/90 px-1.5 text-[13px] text-amber-500 shadow-sm" title="Featured">★</span>}
              {s.kind === 'tracked' && (s.out || s.low) && <span className={clsx('absolute bottom-2 left-2 rounded-md px-1.5 py-0.5 text-[11px] font-semibold shadow-sm', s.out ? 'bg-red-600 text-white' : 'bg-amber-400 text-amber-950')}>
                {s.out ? 'Out of stock' : 'Low stock'}</span>}
            </div>
            <div className="flex flex-1 flex-col p-3">
              <span className="line-clamp-2 text-sm font-semibold leading-snug text-ink group-hover:text-brand-dark">{p.title}</span>
              <span className="mt-1 flex items-baseline gap-2">
                <span className="font-semibold tabular-nums">{priceText(p)}</span>
                {onSale(p) && <span className="text-[11px] font-medium text-[#3F7A0A]">On sale</span>}
              </span>
              {first && (
                <span className="mt-2 flex flex-wrap gap-1">
                  {first.values.slice(0, 8).map((val) => {
                    const vs = p.variants.filter((v) => v.options[first.title] === val);
                    const gone = !p.is_made_to_order && vs.length > 0 && vs.every((v) => v.manage_inventory && !v.allow_backorder && free(v) <= 0);
                    const sw = COLOUR.test(first.title) ? swatch(val) : null;
                    return sw ? <span key={val} title={`${val}${gone ? ' · out of stock' : ''}`} className={clsx('h-4 w-4 rounded-full border border-black/10', gone && 'opacity-30')} style={{ background: sw }} />
                      : <span key={val} title={gone ? 'Out of stock' : undefined} className={clsx('rounded border border-line px-1.5 text-[11px] font-medium', gone ? 'text-ink-faint line-through' : 'text-ink-soft')}>{val}</span>;
                  })}
                  {first.values.length > 8 && <span className="text-[11px] text-ink-faint">+{first.values.length - 8}</span>}
                  {p.options.length > 1 && <span className="text-[11px] text-ink-faint">· {p.variants.length} variants</span>}
                </span>
              )}
              <span className="mt-auto flex items-end justify-between gap-2 pt-2.5">
                <span className="min-w-0 truncate text-[11px] text-ink-mute">{p.categories[0]?.name ?? p.collection?.title ?? ''}{p.brand ? `${p.categories[0] || p.collection ? ' · ' : ''}${p.brand.name}` : ''}</span>
                <span className="shrink-0 text-right">{s.kind === 'made' ? <span className="text-[11px] font-medium text-purple-700">Made to order</span>
                  : s.kind === 'untracked' ? <span className="text-[11px] text-ink-mute">Not tracked</span>
                    : <span className={clsx('text-xs font-semibold tabular-nums', s.out ? 'text-red-600' : s.low ? 'text-amber-700' : 'text-ink-soft')}>{s.free} in stock</span>}</span>
              </span>
            </div>
          </div>
        );
      })}
    </FitGrid>
  );
}
