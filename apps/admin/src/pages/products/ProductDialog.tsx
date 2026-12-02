// A product, in a window centred on the page (adding one, or opening one from the list): what it is and its photos,
// how it's sold (one price and stock, or options and variants), where it's filed (status, categories, collection,
// brand, tags), then how search engines and the AI sales agent see it. Stock changes go through Restock and Count,
// right where its stock shows. Closing with changes not saved asks first.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ContentDialog } from '../../components/ContentDialog.tsx';
import { Info } from '../../components/Info.tsx';
import { Button, ErrorNote, Input, Spinner, Textarea, clsx } from '../../components/ui.tsx';
import { api, del, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { taka } from '../../lib/format.ts';
import { AdjustModal, RestockModal } from '../inventory/StockDialogs.tsx';
import { barcodeInfo, skuFor, skuPrefix } from './codes.ts';
import { ProductMedia, type Img } from './ProductMedia.tsx';
import { KIND, QuickAdd, nameOf, nested, useTaxonomy, type Kind, type TaxRow } from './Taxonomy.tsx';
import {
  MiniSwitch, OptionsEditor, SimplePricing, VariantTable, blankVariant, newKey, syncVariants, titleOf, type Combo, type OptionDraft, type VariantDraft,
} from './Variants.tsx';

type AiNotes = { selling_points: string[]; for_whom: string; faqs: { q: string; a: string }[]; similar_for: string[]; notes: string };
type Draft = {
  title: string; subtitle: string; description: string; status: 'draft' | 'published' | 'archived'; is_featured: boolean; is_made_to_order: boolean;
  category_ids: string[]; collection_id: string; brand_id: string; product_type: string; tags: string[]; model_number: string;
  handle: string; seo_title: string; seo_description: string; ai_notes: AiNotes;
  images: Img[]; kind: 'simple' | 'variants'; options: OptionDraft[]; variants: VariantDraft[]; excluded: Combo[]; sku_prefix: string;
};
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ProductJson = Record<string, any> & { id: string; title: string; handle: string; variants: any[]; options: { title: string; values: string[] }[] };

const blankAi = (): AiNotes => ({ selling_points: [], for_whom: '', faqs: [], similar_for: [], notes: '' });
const emptyDraft = (kind: Draft['kind'] = 'simple'): Draft => ({
  title: '', subtitle: '', description: '', status: 'published', is_featured: false, is_made_to_order: false, category_ids: [], collection_id: '', brand_id: '',
  product_type: '', tags: [], model_number: '', handle: '', seo_title: '', seo_description: '', ai_notes: blankAi(), images: [], kind,
  options: kind === 'variants' ? [{ key: newKey(), title: 'Size', values: [] }] : [], variants: [blankVariant()], excluded: [], sku_prefix: '',
});
const str = (x: unknown) => (x === null || x === undefined ? '' : String(x));

function fromProduct(p: ProductJson): Draft {
  const options = p.options.map((o) => ({ key: newKey(), title: o.title, values: o.values }));
  return {
    title: p.title, subtitle: str(p.subtitle), description: str(p.description), status: p.status, is_featured: !!p.is_featured, is_made_to_order: !!p.is_made_to_order,
    category_ids: (p.categories ?? []).map((c: { id: string }) => c.id), collection_id: str(p.collection_id), brand_id: str(p.brand_id), product_type: str(p.product_type),
    tags: p.tags ?? [], model_number: str(p.model_number), handle: p.handle, seo_title: str(p.seo_title), seo_description: str(p.seo_description),
    ai_notes: { ...blankAi(), ...(p.ai_notes ?? {}) }, images: (p.images ?? []).map((i: Img) => ({ url: i.url, alt: i.alt ?? null })),
    kind: options.length ? 'variants' : 'simple', options, excluded: [], sku_prefix: '',
    variants: p.variants.map((v) => ({
      key: v.id, id: v.id, title: v.title, options: v.options ?? {}, price: str(v.price), compare_at_price: str(v.compare_at_price), cost_price: str(v.cost_price),
      sku: str(v.sku), barcode: str(v.barcode), manage_inventory: v.manage_inventory, allow_backorder: v.allow_backorder, low_stock_threshold: str(v.low_stock_threshold),
      weight_grams: str(v.weight_grams), image_url: v.image_url ?? null, initial_stock: '', stock_on_hand: v.stock_on_hand, stock_reserved: v.stock_reserved,
    })),
  };
}

const num = (s: string) => (s.trim() === '' ? null : Number(s));
function toBody(d: Draft, status: Draft['status']) {
  const opts = d.kind === 'variants' ? d.options.filter((o) => o.title.trim() && o.values.length).map((o) => ({ title: o.title.trim(), values: o.values })) : [];
  const vs = d.kind === 'variants' ? d.variants : [{ ...d.variants[0], title: 'Default', options: {} }];
  const prefix = d.sku_prefix.trim();
  return {
    title: d.title.trim(), subtitle: d.subtitle.trim() || null, description: d.description, status, is_featured: d.is_featured, is_made_to_order: d.is_made_to_order,
    category_ids: d.category_ids, collection_id: d.collection_id || null, brand_id: d.brand_id || null, product_type: d.product_type.trim() || null, tags: d.tags,
    model_number: d.model_number.trim() || null, handle: d.handle.trim() || undefined, seo_title: d.seo_title.trim() || null, seo_description: d.seo_description.trim() || null,
    images: d.images, options: opts,
    ai_notes: { ...d.ai_notes, selling_points: d.ai_notes.selling_points.map((s) => s.trim()).filter(Boolean), similar_for: d.ai_notes.similar_for.map((s) => s.trim()).filter(Boolean),
      faqs: d.ai_notes.faqs.filter((x) => x.q.trim() && x.a.trim()) },
    variants: vs.map((v) => ({
      ...(v.id ? { id: v.id } : {}), title: v.title, options: v.options, price: num(v.price) ?? 0, compare_at_price: num(v.compare_at_price), cost_price: num(v.cost_price) ?? 0,
      // A prefix of your own: blank SKUs from it (otherwise the server makes them from the title).
      sku: v.sku.trim() || (prefix ? skuFor(prefix, opts.map((o) => v.options[o.title] ?? '')) : null), barcode: v.barcode.trim() || null,
      manage_inventory: d.is_made_to_order ? false : v.manage_inventory, allow_backorder: v.allow_backorder, low_stock_threshold: num(v.low_stock_threshold) ?? 0,
      weight_grams: num(v.weight_grams), image_url: v.image_url,
      ...(v.id ? {} : { initial_stock: d.is_made_to_order ? 0 : Math.max(0, Math.round(num(v.initial_stock) ?? 0)) }),
    })),
  };
}

// What stops saving, in words (the first few).
function problemsOf(d: Draft): string[] {
  const out: string[] = [];
  if (!d.title.trim()) out.push('Give it a name');
  if (d.kind === 'variants' && !d.options.some((o) => o.title.trim() && o.values.length)) out.push('Add an option with its values (or make it a single product)');
  const vs = d.kind === 'variants' ? d.variants : d.variants.slice(0, 1);
  if (d.kind === 'variants' && d.options.some((o) => o.values.length && !o.title.trim())) out.push('Name every option');
  if (vs.some((v) => num(v.price) === null)) out.push(d.kind === 'variants' ? 'Give every variant a price' : 'Give it a price');
  if (vs.some((v) => v.barcode.trim() && barcodeInfo(v.barcode.trim()).problem)) out.push('A barcode isn\'t right');
  const skus = vs.map((v) => v.sku.trim().toLowerCase()).filter(Boolean);
  if (new Set(skus).size < skus.length) out.push('Two variants have the same SKU');
  return out;
}

// ---------------------------------------------------------------- pickers for categories, collection, brand

function Picker({ kind, selected, multi, onChange, onNew }: { kind: Kind; selected: string[]; multi?: boolean; onChange: (ids: string[]) => void; onNew: () => void }) {
  const list = useTaxonomy(kind);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const k = KIND[kind];
  const rows = (kind === 'categories' ? nested(list.data ?? []) : (list.data ?? []).map((row) => ({ row, depth: 0 })))
    .filter(({ row }) => !q.trim() || nameOf(kind, row).toLowerCase().includes(q.trim().toLowerCase()));
  const chosen = (list.data ?? []).filter((r) => selected.includes(r.id));
  const toggle = (r: TaxRow) => {
    if (multi) onChange(selected.includes(r.id) ? selected.filter((x) => x !== r.id) : [...selected, r.id]);
    else { onChange(selected.includes(r.id) ? [] : [r.id]); setOpen(false); }
  };
  return (
    <div ref={box} className="relative">
      <div className="flex flex-wrap items-center gap-1.5">
        {chosen.map((r) => (
          <span key={r.id} className={clsx('inline-flex items-center gap-1.5 rounded-lg py-1 pl-1.5 pr-1 text-[13px] font-medium', k.tint)}>
            {r[k.imageKey] ? <img src={r[k.imageKey]!} alt="" className={clsx('h-4 w-4 object-cover', kind === 'brands' ? 'rounded-full bg-white object-contain' : 'rounded')} /> : <span aria-hidden className="text-[11px]">{k.icon}</span>}
            {nameOf(kind, r)}
            <button type="button" onClick={() => onChange(selected.filter((x) => x !== r.id))} aria-label={`Remove ${nameOf(kind, r)}`} className="rounded px-0.5 opacity-60 hover:bg-white/60 hover:opacity-100">✕</button>
          </span>
        ))}
        {(multi || !chosen.length) && (
          <button type="button" onClick={() => setOpen((x) => !x)} aria-expanded={open}
            className="rounded-lg border border-dashed border-slate-300 px-2 py-1 text-[13px] font-medium text-ink-mute transition hover:border-brand hover:text-ink">
            {chosen.length ? '+ Add' : `Choose ${k.one}…`}</button>
        )}
      </div>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 w-64 overflow-hidden rounded-xl border border-line bg-white text-ink shadow-xl">
          {(list.data?.length ?? 0) > 6 && <div className="border-b border-line p-1.5"><Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Find a ${k.one}`} className="!py-1 !text-[13px]" /></div>}
          <div className="max-h-60 overflow-y-auto py-1">
            {!rows.length && <p className="px-3 py-2 text-xs text-ink-mute">{list.data?.length ? 'None match' : `No ${k.many.toLowerCase()} yet`}</p>}
            {rows.map(({ row, depth }) => (
              <button key={row.id} type="button" onClick={() => toggle(row)}
                className={clsx('flex w-full items-center gap-2 px-3 py-1.5 text-left text-[13px] hover:bg-slate-50', depth && 'pl-7')}>
                <span className={clsx('flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px]', selected.includes(row.id) ? 'border-brand bg-brand-lime text-brand-limeFg' : 'border-slate-300')}>{selected.includes(row.id) ? '✓' : ''}</span>
                <span className="min-w-0 flex-1 truncate">{nameOf(kind, row)}</span>
                <span className="text-[11px] tabular-nums text-ink-faint">{row.product_count}</span>
              </button>
            ))}
          </div>
          <button type="button" onClick={() => { setOpen(false); onNew(); }} className="flex w-full items-center gap-1.5 border-t border-line px-3 py-2 text-left text-[13px] font-semibold text-brand-dark hover:bg-brand-soft/40">
            + New {k.one}</button>
        </div>
      )}
    </div>
  );
}

function TagsInput({ tags, onChange }: { tags: string[]; onChange: (t: string[]) => void }) {
  const [t, setT] = useState('');
  const add = (raw: string) => { const vals = raw.split(',').map((s) => s.trim()).filter((s) => s && !tags.includes(s)); if (vals.length) onChange([...tags, ...vals]); setT(''); };
  return (
    <div className="flex min-h-[2.25rem] flex-wrap items-center gap-1 rounded-lg border border-line bg-white px-1.5 py-1 focus-within:border-brand focus-within:ring-2 focus-within:ring-brand-lime/25">
      {tags.map((x) => <span key={x} className="inline-flex items-center gap-1 rounded-md bg-slate-100 py-0.5 pl-2 pr-1 text-xs font-medium">{x}
        <button type="button" onClick={() => onChange(tags.filter((y) => y !== x))} aria-label={`Remove ${x}`} className="text-ink-faint hover:text-red-600">✕</button></span>)}
      <input value={t} onChange={(e) => (e.target.value.includes(',') ? add(e.target.value) : setT(e.target.value))} onKeyDown={(e) => { if (e.key === 'Enter' && t.trim()) { e.preventDefault(); add(t); } }}
        onBlur={() => t.trim() && add(t)} placeholder={tags.length ? '' : 'gift, handmade…'} aria-label="Tags" className="min-w-[5rem] flex-1 bg-transparent px-1 text-[13px] outline-none placeholder:text-ink-faint" />
    </div>
  );
}

function Fold({ title, hint, children, open: start = false }: { title: string; hint?: string; children: ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(start);
  return (
    <section className="rounded-xl border border-line bg-white shadow-sm">
      <button type="button" onClick={() => setOpen((x) => !x)} aria-expanded={open} className="flex w-full items-center gap-2 px-4 py-3 text-left">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-mute">{title}</span>
        {hint && <span className="truncate text-xs text-ink-faint">{hint}</span>}
        <svg viewBox="0 0 20 20" className={clsx('ml-auto h-4 w-4 shrink-0 text-ink-mute transition-transform', open && 'rotate-180')} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="m6 8 4 4 4-4" /></svg>
      </button>
      {open && <div className="border-t border-line px-4 pb-4 pt-3">{children}</div>}
    </section>
  );
}

// ---------------------------------------------------------------- the window

export function ProductDialog({ id, onClose, onOpen, onDone }: { id: string | 'new'; onClose: () => void; onOpen: (id: string) => void; onDone?: (said: string) => void }) {
  return <Product key={id} id={id} onClose={onClose} onOpen={onOpen} onDone={onDone} />;
}

function Product({ id, onClose, onOpen, onDone }: { id: string | 'new'; onClose: () => void; onOpen: (id: string) => void; onDone?: (said: string) => void }) {
  const isNew = id === 'new';
  const can = useCan();
  const w = can('products:write');
  const qc = useQueryClient();
  const p = useQuery({ queryKey: ['product', id], queryFn: () => api<{ product: ProductJson }>(`/admin/products/${id}`), enabled: !isNew });
  const [d, setD] = useState<Draft | null>(isNew ? emptyDraft() : null);
  const [start, setStart] = useState<string>(isNew ? JSON.stringify(emptyDraft()) : '');
  const [created, setCreated] = useState<ProductJson | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [quick, setQuick] = useState<Kind | null>(null);
  const [stock, setStock] = useState<{ mode: 'restock' | 'count'; v: VariantDraft } | null>(null);
  const [saved, setSaved] = useState(false);
  const [tried, setTried] = useState(false);
  const [showSub, setShowSub] = useState(false);
  const [converting, setConverting] = useState(false);

  // Loaded: the form, once; later loads (after a restock or count) only bring the stock numbers in.
  useEffect(() => {
    if (!p.data) return;
    const loaded = fromProduct(p.data.product);
    setD((cur) => {
      if (!cur) { setStart(JSON.stringify(loaded)); return loaded; }
      return { ...cur, variants: cur.variants.map((v) => { const x = loaded.variants.find((y) => y.id && y.id === v.id); return x ? { ...v, stock_on_hand: x.stock_on_hand, stock_reserved: x.stock_reserved } : v; }) };
    });
  }, [p.data]);

  const strip = (x: Draft) => JSON.stringify({ ...x, variants: x.variants.map(({ stock_on_hand: _a, stock_reserved: _b, ...v }) => v) });
  const dirty = !!d && !created && strip(d) !== (start ? strip(JSON.parse(start) as Draft) : '');
  const problems = d ? problemsOf(d) : [];
  const save = useMutation({
    mutationFn: (status: Draft['status']) => post<{ product: ProductJson }>(isNew ? '/admin/products' : `/admin/products/${id}`, toBody(d!, status)),
    onSuccess: (r) => {
      for (const k of ['products', 'products-summary', 'taxonomy', 'inventory']) qc.invalidateQueries({ queryKey: [k] });
      if (isNew) { setCreated(r.product); return; }
      qc.setQueryData(['product', id], r);
      const next = fromProduct(r.product);
      setD(next); setStart(JSON.stringify(next)); setSaved(true);
      onDone?.(`Saved · ${r.product.title}`);
    },
  });
  useEffect(() => { if (!saved) return; const t = setTimeout(() => setSaved(false), 2500); return () => clearTimeout(t); }, [saved]);
  const remove = useMutation({
    mutationFn: () => del(`/admin/products/${id}`),
    onSuccess: () => { for (const k of ['products', 'products-summary', 'taxonomy']) qc.invalidateQueries({ queryKey: [k] }); onDone?.(`Deleted · ${d?.title}`); onClose(); },
  });
  const submit = (status: Draft['status']) => { setTried(true); if (!problemsOf(d!).length) save.mutate(status); };
  const close = () => { if (save.isPending) return; if (dirty) setLeaving(true); else onClose(); };
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role=dialog] [role=dialog]')) { e.preventDefault(); closeRef.current(); }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (d && w) submit(isNew ? 'published' : d.status); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const set = (patch: Partial<Draft>) => setD((x) => (x ? { ...x, ...patch } : x));
  const variantsFor = (x: Draft, options: OptionDraft[], excluded = x.excluded) => syncVariants(options, x.variants, excluded);
  // A variant that exists (with stock or a sale history) goes only when you say so.
  const confirmDrop = (x: Draft, next: VariantDraft[]) => {
    const gone = x.variants.filter((v) => v.id && !next.some((n) => n.id === v.id));
    if (!gone.length) return true;
    const units = gone.filter((v) => v.manage_inventory && (v.stock_on_hand ?? 0) > 0);
    return confirm(`This removes ${gone.length} variant${gone.length > 1 ? 's' : ''}: ${gone.map((v) => v.title).join(', ')}.${units.length
      ? `\n\nTheir stock is written off when you save: ${units.map((v) => `${v.stock_on_hand} × ${v.title}`).join(', ')}.` : ''}`);
  };
  const setOptions = (options: OptionDraft[]) => setD((x) => {
    if (!x) return x;
    const next = variantsFor(x, options);
    return confirmDrop(x, next) ? { ...x, options, variants: next } : x;
  });

  if (!d) return (
    <ContentDialog label="Product" onClose={onClose} maxWidth={1040}>
      <div className="p-10">{p.error ? <ErrorNote error={p.error} /> : <Spinner />}</div>
    </ContentDialog>
  );

  const pr = p.data?.product;
  const made = d.is_made_to_order;
  const single = d.variants[0];
  const totals = d.variants.filter((v) => v.id && v.manage_inventory).reduce((a, v) => ({ on: a.on + (v.stock_on_hand ?? 0), held: a.held + (v.stock_reserved ?? 0) }), { on: 0, held: 0 });
  const prices = d.variants.map((v) => num(v.price)).filter((x): x is number => x !== null);
  const box = 'rounded-xl border border-line bg-white shadow-sm';
  const h3 = 'text-[11px] font-semibold uppercase tracking-wider text-ink-mute';
  // A new product: single or with variants, freely. One that's saved changes only by converting, on purpose.
  const toVariants = () => {
    const options = d.options.length ? d.options : [{ key: newKey(), title: 'Size', values: [] }];
    set({ kind: 'variants', options, variants: syncVariants(options, d.variants, []) });
  };
  const toSingle = (keep: VariantDraft) => set({ kind: 'simple', options: [], excluded: [], variants: [{ ...keep, title: 'Default', options: {} }] });
  const pickKind = (kind: Draft['kind']) => {
    if (kind === d.kind) return;
    if (kind === 'variants') return toVariants();
    if (d.variants.length > 1 && !confirmDrop(d, [d.variants[0]])) return;
    toSingle(d.variants[0]);
  };
  const storefront = import.meta.env.VITE_STOREFRONT_URL ?? 'http://localhost:8000';
  const addImage = (url: string) => setD((x) => (x && !x.images.some((i) => i.url === url) ? { ...x, images: [...x.images, { url }] } : x));
  const savedKind = pr ? (pr.options.length ? 'variants' : 'simple') : null;

  // How it's sold: one price and stock, or options and their variants.
  const howSold = (
    <section className={clsx(box, 'space-y-3 p-3.5')}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className={h3}>{d.kind === 'variants' ? 'Options & variants' : 'Price & stock'}</h3>
        {d.kind === 'variants' && <span className="text-xs text-ink-faint">each combination is a variant: its own price, SKU, photo and stock</span>}
        {!isNew && w && (d.kind === 'simple'
          ? <span className="ml-auto flex items-center gap-1">
            <button type="button" onClick={toVariants} className="rounded-lg border border-dashed border-slate-300 px-2.5 py-1 text-[13px] font-medium text-ink-soft hover:border-brand hover:text-brand-dark">Convert to variants</button>
            <Info>Adds options (size, colour…). This product's stock stays, on its first variant.</Info></span>
          : <button type="button" onClick={() => setConverting(true)} className="ml-auto rounded-lg border border-dashed border-slate-300 px-2.5 py-1 text-[13px] font-medium text-ink-soft hover:border-red-300 hover:text-red-700">
            Convert to single product…</button>)}
      </div>
      {d.kind === 'simple' ? (
        <SimplePricing productId={isNew ? null : id} title={d.title} v={single} made={made} skuPrefixValue={d.sku_prefix} tried={tried}
          onSet={(patch) => set({ variants: [{ ...single, ...patch }] })} onRestock={() => setStock({ mode: 'restock', v: single })} onCount={() => setStock({ mode: 'count', v: single })} />
      ) : (
        <>
          <OptionsEditor options={d.options} onChange={setOptions} disabled={!w}
            onRenameOption={(key, to) => setD((x) => {
              if (!x) return x;
              const from = x.options.find((o) => o.key === key)!.title;
              const ren = (c: Combo) => { if (!(from in c)) return c; const { [from]: val, ...rest } = c; return { ...rest, [to]: val }; };
              const options = x.options.map((o) => (o.key === key ? { ...o, title: to } : o));
              return { ...x, options, excluded: x.excluded.map(ren), variants: x.variants.map((v) => { const o2 = ren(v.options); return { ...v, options: o2, title: titleOf(options, o2) }; }) };
            })}
            onRenameValue={(option, from, to) => setD((x) => {
              if (!x) return x;
              const options = x.options.map((o) => (o.title === option ? { ...o, values: o.values.map((v) => (v === from ? to : v)) } : o));
              const ren = (c: Combo) => (c[option] === from ? { ...c, [option]: to } : c);
              // A SKU made from the old value (Fill SKUs) follows it; one typed by hand stays as it is.
              const prefix = x.sku_prefix || skuPrefix(x.title);
              const auto = (opts: OptionDraft[], c: Combo) => skuFor(prefix, opts.filter((o) => o.title.trim() && o.values.length).map((o) => c[o.title] ?? ''));
              return { ...x, options, excluded: x.excluded.map(ren), variants: x.variants.map((v) => {
                const o2 = ren(v.options);
                const sku = v.sku.trim() && v.sku.trim().toUpperCase() === auto(x.options, v.options) ? auto(options, o2) : v.sku;
                return { ...v, options: o2, title: titleOf(options, o2), sku };
              }) };
            })}
            onRemoveValue={(o, value) => setOptions(d.options.map((x) => (x.key === o.key ? { ...x, values: x.values.filter((v) => v !== value) } : x)))}
            onRemoveOption={(o) => setOptions(d.options.filter((x) => x.key !== o.key))} />
          {d.variants.length > 0 && d.options.some((o) => o.title.trim() && o.values.length) ? (
            <VariantTable productId={isNew ? null : id} title={d.title} options={d.options} variants={d.variants} images={d.images} made={made} onAddImage={addImage} tried={tried}
              excludedCount={d.excluded.length} skuPrefixValue={d.sku_prefix} setSkuPrefix={(sku_prefix) => set({ sku_prefix })}
              onSet={(key, patch) => setD((x) => (x ? { ...x, variants: x.variants.map((v) => (v.key === key ? { ...v, ...patch } : v)) } : x))}
              onSetMany={(patches) => setD((x) => (x ? { ...x, variants: x.variants.map((v) => (patches[v.key] ? { ...v, ...patches[v.key] } : v)) } : x))}
              onRemove={(v) => setD((x) => {
                if (!x) return x;
                const excluded = [...x.excluded, v.options];
                const next = variantsFor(x, x.options, excluded);
                return confirmDrop(x, next) ? { ...x, excluded, variants: next } : x;
              })}
              onRestoreAll={() => setD((x) => (x ? { ...x, excluded: [], variants: variantsFor(x, x.options, []) } : x))}
              onRestock={(v) => setStock({ mode: 'restock', v })} onCount={(v) => setStock({ mode: 'count', v })} />
          ) : (
            <p className="rounded-lg border border-dashed border-line px-3 py-4 text-center text-sm text-ink-mute">Add values to an option (or pick some above): its variants appear here, each with its own price, SKU and stock.</p>
          )}
        </>
      )}
    </section>
  );

  return (
    <ContentDialog label={isNew ? 'New product' : d.title || 'Product'} onClose={created ? undefined : close} maxWidth={1040}>
      <header className="flex shrink-0 items-center gap-2.5 bg-[#151517] px-4 py-2.5 text-white">
        {d.images[0] ? <img src={d.images[0].url} alt="" className="h-8 w-8 rounded-lg object-cover ring-1 ring-white/10" />
          : <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-lime text-base font-bold leading-none text-brand-limeFg" aria-hidden>{isNew ? '+' : '▣'}</span>}
        <div className="min-w-0">
          <h2 className="truncate text-[15px] font-bold leading-tight tracking-tight">{isNew ? 'New product' : d.title || 'Product'}</h2>
          {!isNew && pr && <p className="truncate text-xs text-zinc-400">{d.kind === 'variants' ? `${d.variants.length} variants` : single.sku || 'Single product'}
            {prices.length ? ` · ${Math.min(...prices) === Math.max(...prices) ? taka(prices[0]) : `${taka(Math.min(...prices))} – ${taka(Math.max(...prices))}`}` : ''}
            {!made && totals.on ? ` · ${totals.on - totals.held} free to sell` : ''}</p>}
        </div>
        {isNew ? (
          // New: pick how it's sold.
          <div role="radiogroup" aria-label="How it's sold" className="ml-auto mr-1 flex rounded-lg bg-white/[0.06] p-0.5">
            {([['simple', 'Single product'], ['variants', 'With variants']] as const).map(([k, t]) => (
              <button key={k} type="button" role="radio" aria-checked={d.kind === k} disabled={!w} onClick={() => pickKind(k)}
                className={clsx('rounded-md px-3 py-1 text-[13px] transition', d.kind === k ? 'bg-white/[0.14] font-semibold text-white' : 'text-zinc-400 hover:text-zinc-100')}>{t}</button>
            ))}
          </div>
        ) : (
          // Saved: what it is (changed only by converting it, below).
          <span className="ml-auto mr-1 rounded-md bg-white/[0.08] px-2.5 py-1 text-xs font-medium text-zinc-300" title="Convert it from its Price & stock or Options section">
            {savedKind === 'variants' ? 'With variants' : 'Single product'}{d.kind !== savedKind ? ` → ${d.kind === 'variants' ? 'with variants' : 'single'} (unsaved)` : ''}</span>
        )}
        <button onClick={close} className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white" aria-label="Close">✕</button>
      </header>
      {leaving && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <span className="mr-auto">Close without saving? Your changes will be lost.</span>
          <Button size="sm" onClick={() => setLeaving(false)}>Keep editing</Button>
          <Button size="sm" variant="danger" onClick={onClose}>Discard</Button>
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-canvas p-3">
        <div className="grid gap-3 md:grid-cols-[1fr_17rem] md:items-start">
          <div className="min-w-0 space-y-3">
            {/* What it is, and its photos */}
            <section className={clsx(box, 'p-3.5')}>
              <Input autoFocus={isNew} value={d.title} placeholder="Product name" aria-label="Product name" onChange={(e) => set({ title: e.target.value })} disabled={!w}
                className={clsx('!border-transparent !bg-slate-50 !px-3 !py-2 !text-lg font-semibold focus:!border-brand focus:!bg-white', tried && !d.title.trim() && '!border-red-300')} />
              {showSub || d.subtitle ? (
                <Input value={d.subtitle} autoFocus={showSub && !d.subtitle} placeholder="A short line under the name" aria-label="Subtitle" onChange={(e) => set({ subtitle: e.target.value })} disabled={!w} className="mt-2 !text-[13px]" />
              ) : w && <button type="button" onClick={() => setShowSub(true)} className="mt-1 px-1 text-xs font-medium text-ink-mute hover:text-ink">+ Short line under the name</button>}
              <div className="relative mt-2">
                <Textarea rows={3} value={d.description} placeholder="Describe it: what it is, what it's made of, sizes, care…" aria-label="Description" disabled={!w}
                  onChange={(e) => set({ description: e.target.value })} className="!min-h-[76px] !text-[13px] leading-relaxed" />
                <span className="absolute bottom-2 right-2"><Info side="top">Formatting: **bold**, - for a list, a blank line between paragraphs.</Info></span>
              </div>
              <div className="mt-3 border-t border-line pt-3"><ProductMedia images={d.images} onChange={(images) => set({ images })} disabled={!w} compact /></div>
            </section>
            {d.kind === 'simple' && howSold}
          </div>

          {/* Status, and where it's filed */}
          <aside className={clsx(box, 'divide-y divide-line md:sticky md:top-0')}>
            <div className="space-y-2.5 p-3.5">
              <div role="radiogroup" aria-label="Status" className="grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-0.5">
                {([['published', 'Live', 'bg-[#5DA70C]'], ['draft', 'Draft', 'bg-slate-400'], ['archived', 'Archived', 'bg-amber-500']] as const).map(([s2, t, dot]) => (
                  <button key={s2} type="button" role="radio" aria-checked={d.status === s2} disabled={!w} onClick={() => set({ status: s2 })}
                    title={s2 === 'published' ? 'On the website, and the AI can sell it' : s2 === 'draft' ? 'Hidden while you work on it' : 'Off the website; past orders keep it'}
                    className={clsx('flex items-center justify-center gap-1.5 rounded-md py-1 text-[13px] transition', d.status === s2 ? 'bg-white font-semibold text-ink shadow-sm' : 'text-ink-mute hover:text-ink')}>
                    <span className={clsx('h-1.5 w-1.5 rounded-full', dot)} />{t}</button>
                ))}
              </div>
              <label className="flex items-center justify-between gap-2 text-[13px]"><span className="flex items-center gap-1">Featured<Info>First in the shop's featured lists.</Info></span>
                <MiniSwitch on={d.is_featured} disabled={!w} onChange={(x) => set({ is_featured: x })} label="Featured" /></label>
              <label className="flex items-center justify-between gap-2 text-[13px]"><span className="flex items-center gap-1">Made to order<Info>No stock kept: orders for it are pre-orders, with a production step.</Info></span>
                <MiniSwitch on={made} disabled={!w} onChange={(x) => set({ is_made_to_order: x })} label="Made to order" /></label>
            </div>
            <div className="space-y-2.5 p-3.5">
              {(['categories', 'collections', 'brands'] as const).map((kind) => (
                <div key={kind}>
                  <span className="mb-1 flex items-center gap-1 text-xs font-medium text-ink-soft">{kind === 'categories' ? 'Categories' : kind === 'collections' ? 'Collection' : 'Brand'}<Info>{KIND[kind].hint}</Info></span>
                  <Picker kind={kind} multi={kind === 'categories'} onNew={() => setQuick(kind)}
                    selected={kind === 'categories' ? d.category_ids : kind === 'collections' ? (d.collection_id ? [d.collection_id] : []) : (d.brand_id ? [d.brand_id] : [])}
                    onChange={(ids) => set(kind === 'categories' ? { category_ids: ids } : kind === 'collections' ? { collection_id: ids[0] ?? '' } : { brand_id: ids[0] ?? '' })} />
                </div>
              ))}
              <div>
                <span className="mb-1 flex items-center gap-1 text-xs font-medium text-ink-soft">Tags<Info>Words to find and group it by (search, promotions). Comma or Enter between them.</Info></span>
                <TagsInput tags={d.tags} onChange={(tags) => set({ tags })} />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <label className="block"><span className="mb-1 block text-xs font-medium text-ink-soft">Type</span><Input value={d.product_type} placeholder="Vase" onChange={(e) => set({ product_type: e.target.value })} className="!py-1.5 !text-[13px]" /></label>
                <label className="block"><span className="mb-1 block text-xs font-medium text-ink-soft">Model no.</span><Input value={d.model_number} placeholder="—" onChange={(e) => set({ model_number: e.target.value })} className="!py-1.5 !text-[13px]" /></label>
              </div>
            </div>
            {!isNew && !made && (
              <div className="p-3.5">
                <span className="flex items-center gap-1 text-xs font-medium text-ink-soft">Stock<Info>Tracked variants only. An untracked product sells without limit and still counts in sales, profit and reports.</Info></span>
                {d.variants.some((v) => v.id && v.manage_inventory) ? <>
                  <p className="mt-0.5 text-xl font-bold tabular-nums tracking-tight">{totals.on - totals.held}<span className="ml-1 text-xs font-medium text-ink-mute">free to sell</span></p>
                  <p className="text-[11px] text-ink-mute">{totals.on} on hand{totals.held ? ` · ${totals.held} held for orders` : ''}</p>
                </> : <p className="mt-0.5 text-[13px] text-ink-mute">Not tracked: sells without limit</p>}
              </div>
            )}
          </aside>
        </div>

        {d.kind === 'variants' && howSold}

        <div className="grid gap-3 md:grid-cols-2 md:items-start">
          <Fold title="Search engine listing" hint={d.seo_title || d.title ? '' : 'how it shows on Google'}>
            <div className="mb-3 rounded-lg border border-line bg-slate-50/60 px-3 py-2.5">
              <p className="truncate text-[12px] text-[#1a7f37]">{storefront.replace(/^https?:\/\//, '')} › products › {d.handle || (d.title ? d.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') : 'your-product')}</p>
              <p className="truncate text-[16px] leading-snug text-[#1a0dab]">{d.seo_title || d.title || 'Product name'}</p>
              <p className="line-clamp-2 text-[12px] text-ink-soft">{d.seo_description || d.description.replace(/[*#_-]/g, '').slice(0, 160) || 'The first lines of the description show here.'}</p>
            </div>
            <div className="space-y-2">
              <label className="block"><span className="mb-1 block text-xs font-medium text-ink-soft">Page title</span><Input value={d.seo_title} placeholder={d.title} onChange={(e) => set({ seo_title: e.target.value })} /></label>
              <label className="block"><span className="mb-1 flex items-center gap-1 text-xs font-medium text-ink-soft">Web address<Info>The end of its link. Made from the name if left blank.</Info></span>
                <Input value={d.handle} placeholder="from the name" onChange={(e) => set({ handle: e.target.value.toLowerCase().replace(/[^a-z0-9-]+/g, '-') })} /></label>
              <label className="block"><span className="mb-1 block text-xs font-medium text-ink-soft">Description <span className="text-ink-faint">({d.seo_description.length}/160)</span></span>
                <Textarea rows={2} value={d.seo_description} onChange={(e) => set({ seo_description: e.target.value })} className="!min-h-[56px]" /></label>
            </div>
          </Fold>
          <Fold title="For the AI sales agent" hint="never on the website">
            <div className="space-y-2">
              <label className="block"><span className="mb-1 block text-xs font-medium text-ink-soft">Selling points <span className="text-ink-faint">(one per line)</span></span>
                <Textarea rows={3} value={d.ai_notes.selling_points.join('\n')} onChange={(e) => set({ ai_notes: { ...d.ai_notes, selling_points: e.target.value.split('\n') } })} /></label>
              <label className="block"><span className="mb-1 block text-xs font-medium text-ink-soft">Who it suits</span>
                <Input value={d.ai_notes.for_whom} onChange={(e) => set({ ai_notes: { ...d.ai_notes, for_whom: e.target.value } })} /></label>
              <label className="block"><span className="mb-1 flex items-center gap-1 text-xs font-medium text-ink-soft">Stands in for<Info>Other brands' items it can replace, so a customer's photo of one finds this. Comma between them.</Info></span>
                <Input value={d.ai_notes.similar_for.join(', ')} onChange={(e) => set({ ai_notes: { ...d.ai_notes, similar_for: e.target.value.split(',') } })} /></label>
              <label className="block"><span className="mb-1 block text-xs font-medium text-ink-soft">Anything else it should know</span>
                <Textarea rows={2} value={d.ai_notes.notes} onChange={(e) => set({ ai_notes: { ...d.ai_notes, notes: e.target.value } })} className="!min-h-[56px]" /></label>
              {d.ai_notes.faqs.map((x, i) => (
                <div key={i} className="grid gap-1.5 sm:grid-cols-[1fr_1.5fr_auto]">
                  <Input placeholder="Question" value={x.q} onChange={(e) => set({ ai_notes: { ...d.ai_notes, faqs: d.ai_notes.faqs.map((y, j) => (j === i ? { ...y, q: e.target.value } : y)) } })} />
                  <Input placeholder="Answer" value={x.a} onChange={(e) => set({ ai_notes: { ...d.ai_notes, faqs: d.ai_notes.faqs.map((y, j) => (j === i ? { ...y, a: e.target.value } : y)) } })} />
                  <button type="button" className="px-2 text-ink-faint hover:text-red-600" aria-label="Remove question" onClick={() => set({ ai_notes: { ...d.ai_notes, faqs: d.ai_notes.faqs.filter((_, j) => j !== i) } })}>✕</button>
                </div>
              ))}
              <Button size="sm" onClick={() => set({ ai_notes: { ...d.ai_notes, faqs: [...d.ai_notes.faqs, { q: '', a: '' }] } })}>+ Question it's asked</Button>
            </div>
          </Fold>
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line bg-white px-4 py-2.5">
        {!isNew && can('products:delete') && <Button variant="ghost" className="text-red-600" loading={remove.isPending}
          onClick={() => confirm(`Delete ${d.title}? It leaves the shop and the lists; past orders keep it.`) && remove.mutate()}>Delete</Button>}
        {!isNew && pr && <a href={`${storefront}/products/${pr.handle}`} target="_blank" rel="noreferrer" className="rounded-lg px-2 py-1 text-[13px] font-medium text-ink-mute hover:bg-slate-100 hover:text-ink">View on site ↗</a>}
        <span className="mr-auto min-w-0 truncate text-xs">
          {save.error ? <span className="font-medium text-red-600">{(save.error as Error).message}</span>
            : remove.error ? <span className="font-medium text-red-600">{(remove.error as Error).message}</span>
              : tried && problems.length ? <span className="font-medium text-red-600">{problems.slice(0, 2).join(' · ')}</span>
                : saved ? <span className="font-medium text-[#3F7A0A]">✓ Saved</span>
                  : dirty ? <span className="text-ink-mute">Unsaved changes · ⌘S to save</span> : null}
        </span>
        <Button onClick={close}>{dirty ? 'Cancel' : 'Close'}</Button>
        {w && (isNew ? <>
          <Button loading={save.isPending && save.variables === 'draft'} onClick={() => submit('draft')}>Save as draft</Button>
          <Button variant="primary" loading={save.isPending && save.variables === 'published'} onClick={() => submit('published')}>Add product</Button>
        </> : <Button variant="primary" loading={save.isPending} disabled={!dirty} onClick={() => submit(d.status)}>Save</Button>)}
      </footer>

      {quick && <QuickAdd kind={quick} onClose={() => setQuick(null)} onAdded={(newId) => set(quick === 'categories' ? { category_ids: [...d.category_ids, newId] } : quick === 'collections' ? { collection_id: newId } : { brand_id: newId })} />}
      {converting && <ConvertDialog variants={d.variants} made={made} onClose={() => setConverting(false)} onConvert={(v) => { toSingle(v); setConverting(false); }} />}
      {stock && (stock.mode === 'restock'
        ? <RestockModal v={{ id: stock.v.id!, product_title: d.title, title: stock.v.title, cost_price: num(stock.v.cost_price) ?? 0, stock_on_hand: stock.v.stock_on_hand ?? 0 }} onClose={() => setStock(null)} />
        : <AdjustModal v={{ id: stock.v.id!, product_title: d.title, title: stock.v.title, cost_price: num(stock.v.cost_price) ?? 0, stock_on_hand: stock.v.stock_on_hand ?? 0 }} onClose={() => setStock(null)} />)}
      {created && <Added p={created} onOpen={() => onOpen(created.id)} onAnother={() => { setD(emptyDraft(d.kind)); setStart(JSON.stringify(emptyDraft(d.kind))); setCreated(null); setTried(false); save.reset(); }} onClose={onClose} />}
    </ContentDialog>
  );
}

// Converting to a single product: which variant stays (its price, SKU and stock); the others go, their stock written
// off when it's saved.
function ConvertDialog({ variants, made, onClose, onConvert }: { variants: VariantDraft[]; made: boolean; onClose: () => void; onConvert: (keep: VariantDraft) => void }) {
  const best = [...variants].sort((a, b) => (b.stock_on_hand ?? 0) - (a.stock_on_hand ?? 0))[0];
  const [keep, setKeep] = useState(best.key);
  const gone = variants.filter((v) => v.key !== keep);
  const units = gone.filter((v) => v.id && v.manage_inventory && (v.stock_on_hand ?? 0) > 0);
  return (
    <ContentDialog label="Convert to a single product" onClose={onClose} maxWidth={460}>
      <header className="flex shrink-0 items-center gap-2.5 bg-[#151517] px-4 py-2.5 text-white">
        <h2 className="text-[15px] font-bold tracking-tight">Convert to a single product</h2>
        <button onClick={onClose} className="ml-auto rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white" aria-label="Close">✕</button>
      </header>
      <div className="space-y-3 p-4">
        <p className="text-sm text-ink-soft">Which variant stays? It keeps its price, SKU and stock; the product has no options after.</p>
        <div className="max-h-64 divide-y divide-line overflow-y-auto rounded-xl border border-line">
          {variants.map((v) => (
            <label key={v.key} className={clsx('flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm', keep === v.key && 'bg-brand-soft/40')}>
              <input type="radio" name="keep" className="accent-brand" checked={keep === v.key} onChange={() => setKeep(v.key)} />
              <span className="flex-1 font-medium">{v.title}</span>
              {!made && v.id && v.manage_inventory && <span className="text-xs tabular-nums text-ink-mute">{v.stock_on_hand ?? 0} on hand</span>}
            </label>
          ))}
        </div>
        {gone.length > 0 && <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {gone.length} variant{gone.length > 1 ? 's go' : ' goes'} when you save{units.length ? <>; their stock is written off: <b>{units.map((v) => `${v.stock_on_hand} × ${v.title}`).join(', ')}</b></> : ''}.</p>}
      </div>
      <footer className="flex justify-end gap-2 border-t border-line bg-white px-4 py-2.5">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="danger" onClick={() => onConvert(variants.find((v) => v.key === keep)!)}>Convert</Button>
      </footer>
    </ContentDialog>
  );
}

// Added: what was made, and what next.
function Added({ p, onOpen, onAnother, onClose }: { p: ProductJson; onOpen: () => void; onAnother: () => void; onClose: () => void }) {
  const skus = useMemo(() => p.variants.map((v) => v.sku).filter(Boolean) as string[], [p]);
  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-canvas/95 backdrop-blur-sm">
      <style>{'@keyframes prod-pop { 0% { transform: scale(.5); opacity: 0 } 60% { transform: scale(1.08); opacity: 1 } 100% { transform: scale(1) } }'}</style>
      <div className="flex max-w-md flex-col items-center px-6 text-center">
        <span className="relative">
          {p.thumbnail ? <img src={p.thumbnail} alt="" className="h-24 w-24 rounded-2xl object-cover shadow-lg" style={{ animation: 'prod-pop .5s ease-out both' }} />
            : <span className="flex h-20 w-20 items-center justify-center rounded-full bg-brand-lime text-brand-limeFg shadow-lg" style={{ animation: 'prod-pop .5s ease-out both' }}>
              <svg viewBox="0 0 24 24" className="h-10 w-10" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m5 12.5 4.5 4.5L19 7.5" /></svg></span>}
        </span>
        <h3 className="mt-5 text-2xl font-bold tracking-tight">{p.title} added</h3>
        <p className="mt-1 text-sm text-ink-mute">{p.status === 'published' ? 'Live on the website' : 'Saved as a draft'} · {p.variants.length > 1 ? `${p.variants.length} variants` : 'single product'}
          {skus.length ? ` · SKU ${skus[0]}${skus.length > 1 ? ` … ${skus.at(-1)}` : ''}` : ''}</p>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <Button variant="primary" className="h-10 px-4" onClick={onOpen}>Open it</Button>
          <Button className="h-10 px-4" onClick={onAnother}>+ Add another</Button>
          <Button variant="ghost" className="h-10 px-4" onClick={onClose}>Close</Button>
        </div>
      </div>
    </div>
  );
}
