// Products: everything for sale, as a list (each product with its variants under it) or a grid of cards. Tabs by
// status and by stock (low, out); categories, collections and brands right beside them, each opening the window
// that manages them (and filters by one). A product opens in its window over the page (/products/:id keeps a link to
// it); + Add product opens the same window empty.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { TabStrip } from '../../components/TabStrip.tsx';
import { TopBarSlot } from '../../components/TopBar.tsx';
import { Button, Card, Empty, ErrorNote, Spinner, clsx } from '../../components/ui.tsx';
import { api } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { ViewSwitch } from '../orders/OrderViews.tsx';
import { CustomPieces, PieceDialog } from './CustomPieces.tsx';
import { ProductDialog } from './ProductDialog.tsx';
import { TransferDialog } from './Transfer.tsx';
import { ProductCards, ProductList, ProductListHeader, useProductCols, useProductView, useShowVariants, type PRow } from './ProductViews.tsx';
import { KIND, TaxonomyDialog, nameOf, useTaxonomy, type Kind } from './Taxonomy.tsx';

type Summary = { status: { all: number; published: number; draft: number; archived: number }; stock: { low: number; out: number }; taxonomy: Record<Kind, number>; custom: number };
const PAGE = 48;
const FILTER: Record<Kind, 'category' | 'collection' | 'brand'> = { categories: 'category', collections: 'collection', brands: 'brand' };

export function Products() {
  const { id } = useParams();
  const nav = useNavigate();
  const can = useCan();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'all';
  const q = params.get('q') ?? '';
  const offset = Number(params.get('offset') ?? 0);
  const filters = (Object.keys(FILTER) as Kind[]).map((k) => ({ kind: k, id: params.get(FILTER[k]) })).filter((f): f is { kind: Kind; id: string } => !!f.id);
  const [search, setSearch] = useState(q);
  useEffect(() => setSearch(q), [q]);
  const [view, setView] = useProductView();
  const [cols, cycleCols] = useProductCols();
  const [showVariants, setShowVariants] = useShowVariants();
  const [organise, setOrganise] = useState<Kind | null>(id === 'taxonomy' ? 'categories' : null);
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(null), 3500); return () => clearTimeout(t); }, [note]);

  const update = (fn: (n: URLSearchParams) => void) => { const n = new URLSearchParams(params); fn(n); n.delete('offset'); setParams(n); };
  const query = {
    q: q || undefined, limit: PAGE, offset,
    status: ['published', 'draft', 'archived'].includes(tab) ? tab : undefined, stock: ['low', 'out'].includes(tab) ? tab : undefined,
    ...Object.fromEntries(filters.map((f) => [FILTER[f.kind], f.id])),
  };
  const list = useQuery({ queryKey: ['products', query], queryFn: () => api<{ products: PRow[]; count: number }>('/admin/products', { query }), placeholderData: (x) => x, enabled: tab !== 'custom' });
  const [transfer, setTransfer] = useState(false);
  const [piece, setPiece] = useState(false);
  const summary = useQuery({ queryKey: ['products-summary'], queryFn: () => api<Summary>('/admin/products/summary') });
  const tax = { categories: useTaxonomy('categories'), collections: useTaxonomy('collections'), brands: useTaxonomy('brands') };
  const s = summary.data;
  const products = list.data?.products ?? [];
  const count = list.data?.count ?? 0;

  const open = (pid: string) => nav(`/products/${pid}${params.toString() ? `?${params}` : ''}`);
  const closeDialog = () => nav(`/products${params.toString() ? `?${params}` : ''}`);
  const tabs = [
    { value: 'all', label: 'All', count: s?.status.all ?? null, keep: true },
    { value: 'published', label: 'Live', count: s?.status.published ?? null, dot: 'bg-[#5DA70C]' },
    { value: 'draft', label: 'Draft', count: s?.status.draft ?? null, dot: 'bg-slate-400' },
    { value: 'archived', label: 'Archived', count: s?.status.archived ?? null, dot: 'bg-amber-500' },
    { value: 'low', label: 'Low stock', count: s?.stock.low ?? null, dot: 'bg-amber-400', title: 'A variant at or under its low-stock level' },
    { value: 'out', label: 'Out of stock', count: s?.stock.out ?? null, dot: 'bg-red-500', title: 'Nothing of it can be sold' },
    { value: 'custom', label: 'Custom pieces', count: s?.custom ?? null, dot: 'bg-purple-500', title: 'Made for an order, not kept in the catalog: a light log' },
  ];
  const custom = tab === 'custom';
  const anyVariants = products.some((p) => p.options.length > 0);
  const filtering = !!q || filters.length > 0 || tab !== 'all';

  return (
    <>
      <div className="flex h-full flex-col">
        <TopBarSlot>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
            <form role="search" onSubmit={(e) => { e.preventDefault(); update((n) => (search.trim() ? n.set('q', search.trim()) : n.delete('q'))); }} className="relative">
              <svg viewBox="0 0 20 20" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 4 4" /></svg>
              <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search products" aria-label="Search by name, SKU or model" title="Search by name, SKU or model number"
                className={clsx('h-8 w-44 rounded-lg border pl-8 pr-7 text-[13px] text-zinc-200 outline-none transition-colors placeholder:text-zinc-500 focus:border-brand-lime/60 focus:bg-white/10 2xl:w-56',
                  q ? 'border-brand-lime/60 bg-white/10' : 'border-white/[0.06] bg-white/[0.04] hover:bg-white/[0.08]')} />
              {q && <button type="button" aria-label="Clear search" onClick={() => { setSearch(''); update((n) => n.delete('q')); }} className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded px-1 text-xs text-zinc-400 hover:text-white">✕</button>}
            </form>
            <ViewSwitch value={view} onChange={setView} cols={cols} onCycle={cycleCols} />
          </div>
        </TopBarSlot>

        {/* Tabs, and the three organisers beside them */}
        <div className="flex shrink-0 items-stretch gap-2 border-b border-line bg-white px-4 md:px-6 2xl:gap-3 2xl:px-8">
          <TabStrip value={tab} what="product views" onChange={(v) => update((n) => (v === 'all' ? n.delete('tab') : n.set('tab', v)))} tabs={tabs} />
          <div className="hidden shrink-0 items-center gap-1.5 self-center lg:flex">
            {(Object.keys(KIND) as Kind[]).map((k) => (
              <button key={k} type="button" onClick={() => setOrganise(k)} title={`${KIND[k].many}: ${KIND[k].hint}`}
                className="flex h-8 items-center gap-1.5 rounded-lg border border-line bg-white pl-1.5 pr-2.5 text-[13px] font-medium text-ink transition hover:border-slate-300 hover:bg-slate-50">
                <span className={clsx('flex h-5 w-5 items-center justify-center rounded text-[11px]', KIND[k].tint)} aria-hidden>{KIND[k].icon}</span>
                {KIND[k].many}<span className="tabular-nums text-ink-mute">{s?.taxonomy[k] ?? '·'}</span>
              </button>
            ))}
          </div>
          <button type="button" onClick={() => setOrganise('categories')} className="flex h-8 shrink-0 items-center self-center rounded-lg border border-line px-2.5 text-[13px] font-medium lg:hidden">Organise</button>
          <button type="button" onClick={() => setTransfer(true)} title="Import or export products (CSV)"
            className="flex h-8 shrink-0 items-center gap-1 self-center rounded-lg border border-line bg-white px-2.5 text-[13px] font-medium text-ink transition hover:border-slate-300 hover:bg-slate-50">
            <span aria-hidden>⇅</span><span className="hidden xl:inline">Import / export</span></button>
          {can('products:write') && (custom
            ? <Button variant="primary" className="h-8 shrink-0 self-center px-3" onClick={() => setPiece(true)}><span className="text-base leading-none">+</span> Custom piece</Button>
            : <Button variant="primary" className="h-8 shrink-0 self-center px-3" onClick={() => nav('/products/new')}><span className="text-base leading-none">+</span> Add product</Button>)}
        </div>

        {filters.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 pt-3 md:px-8">
            {filters.map((f) => {
              const row = tax[f.kind].data?.find((r) => r.id === f.id);
              return (
                <button key={f.kind} type="button" onClick={() => update((n) => n.delete(FILTER[f.kind]))}
                  className={clsx('inline-flex items-center gap-1.5 rounded-full py-0.5 pl-2 pr-1.5 text-xs font-medium transition hover:opacity-80', KIND[f.kind].tint)}>
                  <span aria-hidden>{KIND[f.kind].icon}</span>{row ? nameOf(f.kind, row) : '…'}<span className="opacity-60" aria-label="Remove">✕</span>
                </button>
              );
            })}
            <button type="button" onClick={() => update((n) => { for (const k of Object.values(FILTER)) n.delete(k); })} className="ml-1 text-xs font-medium text-ink-mute hover:text-ink">Clear</button>
          </div>
        )}

        {!custom && view === 'list' && products.length > 0 && <ProductListHeader showVariants={showVariants} setShowVariants={setShowVariants} anyVariants={anyVariants} />}
        <div className={clsx('relative min-h-0 flex-1 overflow-auto pb-16 [scrollbar-gutter:stable]', !custom && view === 'list' && products.length ? 'bg-white' : 'px-4 pt-4 md:px-8')}>
          {custom ? <CustomPieces q={q} onAdd={() => setPiece(true)} /> : list.isLoading ? <Card><Spinner /></Card> : list.error ? <Card><ErrorNote error={list.error} /></Card> : !products.length ? (
            filtering ? (
              <Card><Empty title="Nothing here">No products match. <button className="font-medium text-brand hover:underline" onClick={() => setParams(new URLSearchParams())}>Show all products</button></Empty></Card>
            ) : (
              <div className="mx-auto mt-8 flex max-w-md flex-col items-center text-center">
                <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-lime text-3xl text-brand-limeFg shadow-sm" aria-hidden>+</span>
                <h2 className="mt-4 text-xl font-bold tracking-tight">Add your first product</h2>
                <p className="mt-1 text-sm text-ink-mute">A single item with one price, or one with sizes and colours: each variant gets its own price, SKU, barcode and stock.</p>
                {can('products:write') && <Button variant="primary" className="mt-5 h-10 px-5" onClick={() => nav('/products/new')}>+ Add product</Button>}
                <button type="button" className="mt-3 text-sm font-medium text-ink-mute hover:text-ink" onClick={() => setOrganise('categories')}>Set up categories and brands first</button>
              </div>
            )
          ) : view === 'list' ? <ProductList products={products} onOpen={open} showVariants={showVariants} /> : <ProductCards products={products} onOpen={open} cols={cols} />}

          {!custom && count > PAGE && (
            <div className={clsx('flex items-center justify-end gap-2 py-3 text-sm text-ink-mute', view === 'list' ? 'px-4 md:px-8' : '')}>
              {offset + 1}–{Math.min(offset + PAGE, count)} of {count}
              <Button size="sm" disabled={!offset} onClick={() => setParams((n) => { n.set('offset', String(Math.max(0, offset - PAGE))); return n; })}>Previous</Button>
              <Button size="sm" disabled={offset + PAGE >= count} onClick={() => setParams((n) => { n.set('offset', String(offset + PAGE)); return n; })}>Next</Button>
            </div>
          )}
        </div>
        {note && (
          <div className="pointer-events-none fixed inset-x-0 bottom-5 z-20 flex justify-center px-4">
            <div className="pointer-events-auto flex items-center gap-3 rounded-xl bg-obsidian px-4 py-2.5 text-sm text-obsidian-fg shadow-lg">{note}
              <button onClick={() => setNote(null)} aria-label="Dismiss" className="opacity-60 hover:opacity-100">✕</button></div>
          </div>
        )}
      </div>

      {id && id !== 'taxonomy' && <ProductDialog id={id} onClose={closeDialog} onOpen={(pid) => nav(`/products/${pid}`, { replace: true })} onDone={setNote} />}
      {transfer && <TransferDialog onClose={() => setTransfer(false)} onDone={setNote} />}
      {piece && <PieceDialog piece={null} onClose={() => setPiece(false)} onSaved={setNote} />}
      {organise && <TaxonomyDialog initial={organise} onClose={() => { setOrganise(null); if (id === 'taxonomy') nav('/products'); }}
        onPick={(kind, row) => update((n) => { n.set(FILTER[kind], row.id); n.delete('tab'); })} />}
    </>
  );
}
