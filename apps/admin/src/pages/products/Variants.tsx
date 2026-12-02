// How a product is sold: one price and stock (a simple product), or options (Size, Colour…) whose combinations are
// its variants, each with its own price, cost, SKU, barcode, photo and stock. Options: values are chips (click one to
// rename it: its variant keeps its stock and history); every combination becomes a variant unless taken out. Bulk
// tools set prices for all (or all of one value), fill SKUs from a prefix and make barcodes. Stock: opening stock
// for a new variant; for one that exists, what's on the shelf with Restock and Count right there (the Stock books).
import JsBarcode from 'jsbarcode';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Info } from '../../components/Info.tsx';
import { Button, Input, Toggle, clsx } from '../../components/ui.tsx';
import { post, upload } from '../../lib/api.ts';
import { taka } from '../../lib/format.ts';
import { FORMAT_NAME, barcodeInfo, skuFor, skuPrefix } from './codes.ts';
import type { Img } from './ProductMedia.tsx';

export type OptionDraft = { key: string; title: string; values: string[] };
export type VariantDraft = {
  key: string; id?: string; title: string; options: Record<string, string>;
  price: string; compare_at_price: string; cost_price: string; sku: string; barcode: string;
  manage_inventory: boolean; allow_backorder: boolean; low_stock_threshold: string; weight_grams: string; image_url: string | null;
  initial_stock: string; stock_on_hand?: number; stock_reserved?: number;
};
export type Combo = Record<string, string>;

let seq = 0;
export const newKey = () => `k${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
export const blankVariant = (patch: Partial<VariantDraft> = {}): VariantDraft => ({
  key: newKey(), title: 'Default', options: {}, price: '', compare_at_price: '', cost_price: '', sku: '', barcode: '', manage_inventory: true, allow_backorder: false,
  low_stock_threshold: '3', weight_grams: '', image_url: null, initial_stock: '', ...patch,
});
const usable = (options: OptionDraft[]) => options.filter((o) => o.title.trim() && o.values.length);
export const titleOf = (options: OptionDraft[], c: Combo) => usable(options).map((o) => c[o.title]).filter(Boolean).join(' / ') || 'Default';
const same = (options: OptionDraft[], a: Combo, b: Combo) => usable(options).every((o) => (a[o.title] ?? o.values[0]) === (b[o.title] ?? o.values[0]));

// The variants these options make: every combination (but those taken out), each keeping what was entered for it.
// A variant made before an option existed counts as that option's first value (so adding Size to a product with stock
// keeps the stock, on its first size). New ones start from the first variant's price and cost.
export function syncVariants(options: OptionDraft[], variants: VariantDraft[], excluded: Combo[]): VariantDraft[] {
  const valid = usable(options);
  if (!valid.length) return [{ ...(variants[0] ?? blankVariant()), title: 'Default', options: {} }];
  let combos: Combo[] = [{}];
  for (const o of valid) combos = combos.flatMap((c) => o.values.map((v) => ({ ...c, [o.title]: v })));
  const base = variants[0];
  const used = new Set<string>();
  return combos.filter((c) => !excluded.some((x) => same(valid, x, c))).map((c) => {
    const found = variants.find((v) => !used.has(v.key) && same(valid, v.options, c));
    if (found) { used.add(found.key); return { ...found, options: c, title: titleOf(valid, c) }; }
    return blankVariant({ options: c, title: titleOf(valid, c), price: base?.price ?? '', compare_at_price: base?.compare_at_price ?? '', cost_price: base?.cost_price ?? '',
      manage_inventory: base?.manage_inventory ?? true, allow_backorder: base?.allow_backorder ?? false, low_stock_threshold: base?.low_stock_threshold ?? '3', weight_grams: base?.weight_grams ?? '' });
  });
}

const n = (s: string) => (s.trim() === '' ? null : Number(s));
export const margin = (price: string, cost: string) => {
  const p = n(price), c = n(cost);
  return p && p > 0 && c !== null ? Math.round(((p - c) / p) * 100) : null;
};
const COLOUR = /^colou?r$|^shade$/i;
const swatch = (value: string) => (typeof CSS !== 'undefined' && CSS.supports('color', value.replace(/\s+/g, '').toLowerCase()) ? value.replace(/\s+/g, '').toLowerCase() : null);

// ---------------------------------------------------------------- small pieces

export function Money({ value, onChange, placeholder, label, className, invalid }: { value: string; onChange: (v: string) => void; placeholder?: string; label: string; className?: string; invalid?: boolean }) {
  return (
    <label className={clsx('relative block', className)}>
      <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[13px] text-ink-faint">৳</span>
      <Input type="number" min={0} step="any" inputMode="decimal" value={value} placeholder={placeholder} aria-label={label} onChange={(e) => onChange(e.target.value)}
        className={clsx('!pl-6 tabular-nums', invalid && '!border-red-300 !bg-red-50/40')} />
    </label>
  );
}

export function BarcodePicture({ value, className }: { value: string; className?: string }) {
  const ref = useRef<SVGSVGElement>(null);
  const info = barcodeInfo(value);
  useEffect(() => {
    if (!ref.current) return;
    try {
      JsBarcode(ref.current, value, { format: info.problem ? 'CODE128' : info.format, displayValue: true, fontSize: 13, height: 46, margin: 4, width: 1.6, background: 'transparent' });
    } catch { ref.current.innerHTML = ''; }
  }, [value, info.format, info.problem]);
  return <svg ref={ref} className={clsx('max-w-full', className)} aria-label={`Barcode ${value}`} />;
}

function CodeNote({ problem, taken, dup }: { problem?: string | null; taken?: string; dup?: boolean }) {
  const text = problem ?? (taken ? `Used by ${taken}` : dup ? 'Twice on this product' : null);
  return text ? <span className="mt-0.5 block truncate text-[11px] font-medium text-red-600" title={text}>{text}</span> : null;
}

// SKUs and barcodes another product already uses: asked as you type (a moment after you stop).
export function useTakenCodes(productId: string | null, variants: VariantDraft[]) {
  const [taken, setTaken] = useState<{ sku: Record<string, string>; barcode: Record<string, string> }>({ sku: {}, barcode: {} });
  const skus = variants.map((v) => v.sku.trim()).filter(Boolean);
  const bars = variants.map((v) => v.barcode.trim()).filter(Boolean);
  const sig = JSON.stringify([skus, bars]);
  useEffect(() => {
    if (!skus.length && !bars.length) { setTaken({ sku: {}, barcode: {} }); return; }
    const t = setTimeout(() => {
      post<{ sku: Record<string, string>; barcode: Record<string, string> }>('/admin/products/codes/check', { product_id: productId, skus, barcodes: bars })
        .then(setTaken).catch(() => {});
    }, 450);
    return () => clearTimeout(t);
  }, [sig, productId]); // eslint-disable-line react-hooks/exhaustive-deps
  const dupSku = (v: VariantDraft) => !!v.sku.trim() && variants.some((x) => x.key !== v.key && x.sku.trim().toLowerCase() === v.sku.trim().toLowerCase());
  const dupBar = (v: VariantDraft) => !!v.barcode.trim() && variants.some((x) => x.key !== v.key && x.barcode.trim() === v.barcode.trim());
  const takenSku = (v: VariantDraft) => taken.sku[v.sku.trim()];
  const takenBar = (v: VariantDraft) => taken.barcode[v.barcode.trim()];
  const problems = variants.some((v) => dupSku(v) || dupBar(v) || takenSku(v) || takenBar(v) || (v.barcode.trim() && barcodeInfo(v.barcode.trim()).problem));
  return { dupSku, dupBar, takenSku, takenBar, problems };
}

export async function newBarcodes(count: number) {
  return (await post<{ barcodes: string[] }>('/admin/products/barcodes', { count })).barcodes;
}

// Stock for one variant: opening stock while it's new; then what's on the shelf, with Restock and Count.
export function StockCell({ v, made, onSet, onRestock, onCount, compact }: {
  v: VariantDraft; made: boolean; onSet: (patch: Partial<VariantDraft>) => void; onRestock?: () => void; onCount?: () => void; compact?: boolean;
}) {
  if (made) return <span className="text-xs text-ink-mute">Made to order</span>;
  if (!v.manage_inventory) return <span className="text-xs text-ink-mute">Not tracked</span>;
  if (!v.id) {
    return (
      <label className="block" title="Opening stock: what's on the shelf now (recorded at the cost price)">
        <Input type="number" min={0} inputMode="numeric" value={v.initial_stock} placeholder="0" aria-label="Opening stock" className="tabular-nums" onChange={(e) => onSet({ initial_stock: e.target.value })} />
        {!compact && <span className="mt-0.5 block text-[11px] text-ink-faint">opening stock</span>}
      </label>
    );
  }
  const on = v.stock_on_hand ?? 0, held = v.stock_reserved ?? 0, free = on - held;
  const low = free <= Number(v.low_stock_threshold || 0);
  return (
    <span className="flex items-center gap-1.5">
      <span className="min-w-0 leading-tight">
        <span className={clsx('block text-sm font-semibold tabular-nums', free <= 0 ? 'text-red-600' : low ? 'text-amber-700' : 'text-ink')}>{free} <span className="text-[11px] font-normal text-ink-mute">free</span></span>
        {compact ? <>
          <span className="block whitespace-nowrap text-[11px] text-ink-mute">{on} on hand</span>
          {held > 0 && <span className="block whitespace-nowrap text-[11px] text-ink-mute">{held} held</span>}
        </> : <span className="block whitespace-nowrap text-[11px] text-ink-mute">{on} on hand{held ? ` · ${held} held` : ''}</span>}
      </span>
      {(onRestock || onCount) && !compact && (
        <span className="ml-3 flex shrink-0 gap-1.5">
          {onRestock && <Button size="sm" type="button" onClick={onRestock} title="Units in, with their cost">+ Restock</Button>}
          {onCount && <Button size="sm" type="button" variant="ghost" onClick={onCount} title="Count the shelf, or write units off">Count</Button>}
        </span>
      )}
      {(onRestock || onCount) && compact && (
        <span className="ml-auto flex shrink-0 gap-0.5">
          {onRestock && <button type="button" onClick={onRestock} title="Restock: units in, with their cost" className="flex h-6 w-6 items-center justify-center rounded-md border border-line bg-white text-sm font-semibold text-ink-soft hover:border-brand hover:text-brand-dark">+</button>}
          {onCount && <button type="button" onClick={onCount} title="Count the shelf, or write units off" className="flex h-6 w-6 items-center justify-center rounded-md border border-line bg-white text-ink-soft hover:border-slate-400 hover:text-ink">
            <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="M5 4h10v12H5zM8 8h4M8 11h4" /></svg></button>}
        </span>
      )}
    </span>
  );
}

// ---------------------------------------------------------------- options

const SUGGEST = ['Size', 'Colour', 'Material', 'Style', 'Pack', 'Weight', 'Volume', 'Finish'];
// Values to add with a click, by the option's name: a whole run (S M L XL), or one at a time (colours).
const PRESETS: { test: RegExp; runs?: string[][]; each?: string[] }[] = [
  { test: /^size$/i, runs: [['S', 'M', 'L', 'XL'], ['XS', 'S', 'M', 'L', 'XL', 'XXL'], ['28', '30', '32', '34', '36'], ['Free size']] },
  { test: COLOUR, each: ['Black', 'White', 'Red', 'Navy', 'Blue', 'Green', 'Olive', 'Beige', 'Grey', 'Pink', 'Maroon', 'Brown', 'Mustard', 'Ivory'] },
  { test: /^material$|^fabric$/i, each: ['Cotton', 'Linen', 'Silk', 'Muslin', 'Georgette', 'Leather', 'Jute', 'Wood', 'Ceramic', 'Brass'] },
  { test: /^pack|^quantity$|^set$/i, runs: [['1', '2', '3'], ['Pack of 2', 'Pack of 4', 'Pack of 6']] },
  { test: /^weight$/i, runs: [['250g', '500g', '1kg'], ['100g', '200g', '500g']] },
  { test: /^volume$/i, runs: [['100ml', '250ml', '500ml', '1L']] },
  { test: /^style$|^finish$/i, each: ['Matte', 'Glossy', 'Natural', 'Plain', 'Printed', 'Embroidered'] },
];

function ValueChips({ option, onAdd, onRename, onRemove }: { option: OptionDraft; onAdd: (vals: string[]) => void; onRename: (from: string, to: string) => void; onRemove: (v: string) => void }) {
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const colour = COLOUR.test(option.title.trim());
  const has = (v: string) => option.values.some((x) => x.toLowerCase() === v.toLowerCase());
  const commit = (raw: string) => {
    const vals = raw.split(',').map((s) => s.trim()).filter((s) => s && !has(s));
    if (vals.length) onAdd([...new Set(vals)]);
    setText('');
  };
  const preset = PRESETS.find((p) => p.test.test(option.title.trim()));
  const runs = (preset?.runs ?? []).filter((r) => r.some((v) => !has(v)));
  const each = (preset?.each ?? []).filter((v) => !has(v)).slice(0, 10);
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex min-h-[2.25rem] flex-wrap items-center gap-1.5 rounded-lg border border-line bg-white px-1.5 py-1 focus-within:border-brand focus-within:ring-2 focus-within:ring-brand-lime/25">
        {option.values.map((v) => editing === v ? (
          <input key={v} autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} aria-label={`Rename ${v}`}
            onBlur={() => { const to = draft.trim(); if (to && to !== v && !option.values.includes(to)) onRename(v, to); setEditing(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(null); }}
            className="w-24 rounded-md border border-brand px-2 py-0.5 text-[13px] outline-none" />
        ) : (
          <span key={v} className="group inline-flex items-center gap-1 rounded-md bg-slate-100 py-0.5 pl-2 pr-1 text-[13px] font-medium text-ink">
            {colour && swatch(v) && <span className="h-3 w-3 rounded-full border border-black/10" style={{ background: swatch(v)! }} aria-hidden />}
            <button type="button" onClick={() => { setEditing(v); setDraft(v); }} title="Click to rename (its variant keeps its stock)" className="hover:underline">{v}</button>
            <button type="button" onClick={() => onRemove(v)} aria-label={`Remove ${v}`} className="rounded px-0.5 text-ink-faint hover:bg-slate-200 hover:text-red-600">✕</button>
          </span>
        ))}
        <input value={text} onChange={(e) => (e.target.value.includes(',') ? commit(e.target.value) : setText(e.target.value))}
          onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === 'Tab') && text.trim()) { e.preventDefault(); commit(text); } }}
          onBlur={() => text.trim() && commit(text)} onPaste={(e) => { const t = e.clipboardData.getData('text'); if (t.includes(',') || t.includes('\n')) { e.preventDefault(); commit(t.replace(/\n/g, ',')); } }}
          placeholder={option.values.length ? 'Add value' : 'Type values, comma between'} aria-label={`Add ${option.title || 'option'} values`}
          className="min-w-[7rem] flex-1 bg-transparent px-1 py-0.5 text-[13px] outline-none placeholder:text-ink-faint" />
      </div>
      {(runs.length > 0 || each.length > 0) && (
        <div className="flex flex-wrap items-center gap-1 pl-0.5">
          <span className="mr-0.5 text-[11px] text-ink-faint">Quick add</span>
          {runs.map((r) => (
            <button key={r.join()} type="button" onClick={() => onAdd(r.filter((v) => !has(v)))} className="rounded-full border border-line bg-white px-2 py-px text-[11px] font-medium text-ink-soft hover:border-brand hover:text-brand-dark">
              {r.length > 1 ? r.join(' · ') : r[0]}</button>
          ))}
          {each.map((v) => (
            <button key={v} type="button" onClick={() => onAdd([v])} className="inline-flex items-center gap-1 rounded-full border border-line bg-white px-2 py-px text-[11px] font-medium text-ink-soft hover:border-brand hover:text-brand-dark">
              {colour && swatch(v) && <span className="h-2.5 w-2.5 rounded-full border border-black/10" style={{ background: swatch(v)! }} aria-hidden />}+ {v}</button>
          ))}
        </div>
      )}
    </div>
  );
}

export function OptionsEditor({ options, onChange, onRenameValue, onRenameOption, onRemoveValue, onRemoveOption, disabled }: {
  options: OptionDraft[]; onChange: (o: OptionDraft[]) => void; onRenameValue: (option: string, from: string, to: string) => void;
  onRenameOption: (key: string, to: string) => void; onRemoveValue: (option: OptionDraft, value: string) => void; onRemoveOption: (option: OptionDraft) => void; disabled?: boolean;
}) {
  const left = SUGGEST.filter((s) => !options.some((o) => o.title.trim().toLowerCase() === s.toLowerCase()));
  return (
    <div className={clsx('space-y-2.5', disabled && 'pointer-events-none opacity-60')}>
      {options.map((o, i) => (
        <div key={o.key} className="grid items-start gap-2 sm:grid-cols-[9rem_1fr_auto]">
          <Input list="option-names" value={o.title} placeholder={`Option ${i + 1}`} aria-label={`Option ${i + 1} name`}
            onChange={(e) => onRenameOption(o.key, e.target.value)} className="font-medium" />
          <ValueChips option={o} onAdd={(vals) => onChange(options.map((x) => (x.key === o.key ? { ...x, values: [...x.values, ...vals] } : x)))}
            onRename={(from, to) => onRenameValue(o.title, from, to)} onRemove={(v) => onRemoveValue(o, v)} />
          <button type="button" onClick={() => onRemoveOption(o)} aria-label={`Remove option ${o.title}`} title="Remove this option"
            className="mt-1 rounded-md px-2 py-1 text-ink-faint hover:bg-red-50 hover:text-red-600">✕</button>
        </div>
      ))}
      <datalist id="option-names">{left.map((s) => <option key={s} value={s} />)}</datalist>
      {options.length < 3 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-mute">{options.length ? 'Another option:' : 'Sold in different:'}</span>
          {left.slice(0, 5).map((s) => (
            <button key={s} type="button" onClick={() => onChange([...options, { key: newKey(), title: s, values: [] }])}
              className="rounded-lg border border-dashed border-slate-300 px-2.5 py-0.5 text-[13px] font-medium text-ink-soft hover:border-brand hover:text-brand-dark">+ {s}</button>
          ))}
          <button type="button" onClick={() => onChange([...options, { key: newKey(), title: '', values: [] }])} className="text-[13px] font-medium text-ink-mute hover:text-ink">Other…</button>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- the variants table

// A small on/off switch (half on: some of the variants it stands for are on).
export function MiniSwitch({ on, mixed, onChange, label, disabled }: { on: boolean; mixed?: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={mixed ? 'mixed' : on} aria-label={label} title={label} disabled={disabled} onClick={() => onChange(mixed ? true : !on)}
      className={clsx('relative inline-flex h-[18px] w-8 shrink-0 rounded-full transition', on ? 'bg-brand-lime' : mixed ? 'bg-brand-lime/45' : 'bg-slate-300', disabled ? 'cursor-not-allowed opacity-40' : 'cursor-pointer')}>
      <span className={clsx('absolute top-0.5 h-3.5 w-3.5 rounded-full bg-white shadow transition-all', on ? 'left-[16px]' : mixed ? 'left-[9px]' : 'left-0.5')} />
    </button>
  );
}

// A variant's photo (or a group's): one of the product's photos, or a new one (it joins the product's photos too).
function ImagePick({ value, mixed, images, onPick, onUpload, label }: { value: string | null; mixed?: boolean; images: Img[]; onPick: (url: string | null) => void; onUpload: (url: string) => void; label: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const up = async (files: FileList | null) => {
    const f = Array.from(files ?? []).filter((x) => x.type.startsWith('image/'));
    if (!f.length) return;
    setBusy(true);
    try { const [u] = await upload(f.slice(0, 1), 'products'); onUpload(u.url); onPick(u.url); setOpen(false); } finally { setBusy(false); }
  };
  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen((x) => !x)} title={label} aria-label={label}
        className={clsx('relative flex h-9 w-9 items-center justify-center overflow-hidden rounded-lg border bg-white transition', value ? 'border-line' : 'border-dashed border-slate-300 text-ink-faint hover:border-brand hover:text-brand-dark')}>
        {value ? <img src={value} alt="" className="h-full w-full object-cover" /> : busy ? <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-300 border-t-brand" />
          : <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><rect x="3" y="4" width="14" height="12" rx="2" /><path d="m17 13-4-4-7 7" /><path d="M14.5 2v3M13 3.5h3" strokeLinecap="round" /></svg>}
        {mixed && <span className="absolute inset-x-0 bottom-0 bg-black/55 text-center text-[8px] font-semibold uppercase text-white">mixed</span>}
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1 w-60 rounded-xl border border-line bg-white p-2 text-ink shadow-xl">
          <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-mute">{label}</div>
          <div className="grid grid-cols-4 gap-1.5">
            {images.map((img) => (
              <button key={img.url} type="button" onClick={() => { onPick(img.url); setOpen(false); }}
                className={clsx('aspect-square overflow-hidden rounded-md border', value === img.url ? 'border-brand ring-2 ring-brand-lime/40' : 'border-line hover:border-slate-400')}>
                <img src={img.url} alt="" className="h-full w-full object-cover" /></button>
            ))}
            <label className="flex aspect-square cursor-pointer flex-col items-center justify-center rounded-md border-2 border-dashed border-slate-300 text-ink-mute hover:border-brand hover:text-brand-dark" title="Upload a photo">
              {busy ? <span className="h-3 w-3 animate-spin rounded-full border-2 border-slate-300 border-t-brand" /> : <><span className="text-base leading-none">+</span><span className="text-[10px] font-medium">Upload</span></>}
              <input type="file" accept="image/*" className="hidden" onChange={(e) => { void up(e.target.files); e.target.value = ''; }} />
            </label>
          </div>
          {value && <button type="button" onClick={() => { onPick(null); setOpen(false); }} className="mt-1.5 text-xs text-ink-mute hover:text-red-600">No photo of its own (use the main photo)</button>}
        </div>
      )}
    </div>
  );
}

const COLS = 'grid-cols-[2.25rem_minmax(7rem,1.1fr)_5.5rem_5.5rem_5.5rem_minmax(7rem,1fr)_minmax(8.75rem,1fr)_7.75rem_3rem_3.75rem_1.5rem]';
const same1 = <T,>(xs: T[]) => (xs.length && xs.every((x) => x === xs[0]) ? xs[0] : undefined);

export function VariantTable({ productId, title, options, variants, images, made, excludedCount, onSet, onRemove, onRestoreAll, onSetMany, onRestock, onCount, onAddImage, skuPrefixValue, setSkuPrefix, tried }: {
  productId: string | null; title: string; options: OptionDraft[]; variants: VariantDraft[]; images: Img[]; made: boolean; excludedCount: number; tried?: boolean;
  onSet: (key: string, patch: Partial<VariantDraft>) => void; onRemove: (v: VariantDraft) => void; onRestoreAll: () => void;
  onSetMany: (patches: Record<string, Partial<VariantDraft>>) => void; onRestock: (v: VariantDraft) => void; onCount: (v: VariantDraft) => void; onAddImage: (url: string) => void;
  skuPrefixValue: string; setSkuPrefix: (p: string) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [folded, setFolded] = useState<Record<string, boolean>>({});
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulk, setBulk] = useState({ scope: 'all', price: '', compare_at_price: '', cost_price: '', initial_stock: '' });
  const [making, setMaking] = useState(false);
  const codes = useTakenCodes(productId, variants);
  const valid = usable(options);
  const prefix = skuPrefixValue || skuPrefix(title);
  // Grouped by colour (photos usually go by colour), else by the first option, once there are two options.
  const by = valid.length >= 2 ? valid.find((o) => COLOUR.test(o.title.trim())) ?? valid[0] : null;
  const rest = by ? valid.filter((o) => o !== by) : valid;
  const groups = by ? by.values.map((val) => ({ val, vs: variants.filter((v) => v.options[by.title] === val) })).filter((g) => g.vs.length) : [{ val: '', vs: variants }];
  const setAll = (vs: VariantDraft[], patch: Partial<VariantDraft>) => onSetMany(Object.fromEntries(vs.map((v) => [v.key, patch])));
  const scoped = bulk.scope === 'all' ? variants : variants.filter((v) => Object.entries(v.options).some(([k, x]) => `${k}\u0001${x}` === bulk.scope));
  const applyBulk = () => {
    const patch: Partial<VariantDraft> = {};
    for (const f of ['price', 'compare_at_price', 'cost_price'] as const) if (bulk[f].trim() !== '') patch[f] = bulk[f];
    onSetMany(Object.fromEntries(scoped.map((v) => [v.key, { ...patch, ...(bulk.initial_stock.trim() !== '' && !v.id ? { initial_stock: bulk.initial_stock } : {}) }])));
    setBulk({ ...bulk, price: '', compare_at_price: '', cost_price: '', initial_stock: '' });
    setBulkOpen(false);
  };
  const fillSkus = () => {
    const blank = variants.filter((v) => !v.sku.trim());
    const targets = blank.length ? blank : confirm('Every variant has a SKU. Make them all again from the prefix?') ? variants : [];
    onSetMany(Object.fromEntries(targets.map((v) => [v.key, { sku: skuFor(prefix, valid.map((o) => v.options[o.title] ?? '')) }])));
  };
  const fillBarcodes = async () => {
    const blank = variants.filter((v) => !v.barcode.trim());
    if (!blank.length) return;
    setMaking(true);
    try { const got = await newBarcodes(blank.length); onSetMany(Object.fromEntries(blank.map((v, i) => [v.key, { barcode: got[i] }]))); } finally { setMaking(false); }
  };
  const noBarcode = variants.filter((v) => !v.barcode.trim()).length;
  const tracked = variants.filter((v) => v.manage_inventory).length;
  const backs = variants.filter((v) => v.allow_backorder).length;
  const head = 'text-[11px] font-semibold uppercase tracking-wider text-ink-mute';

  const row = (v: VariantDraft, inGroup: boolean) => {
    const m = margin(v.price, v.cost_price);
    const bc = v.barcode.trim() ? barcodeInfo(v.barcode.trim()) : null;
    const expanded = open === v.key;
    const sale = n(v.compare_at_price) !== null && n(v.price) !== null && n(v.compare_at_price)! > n(v.price)!;
    return (
      <div key={v.key} className={clsx('border-t border-line', expanded && 'bg-slate-50/60')}>
        <div className={clsx('grid items-start gap-2 px-3 py-2', COLS)}>
          <ImagePick value={v.image_url} images={images} onPick={(url) => onSet(v.key, { image_url: url })} onUpload={onAddImage} label={`${v.title} photo`} />
          <span className={clsx('min-w-0 pt-1', inGroup && 'border-l-2 border-slate-200 pl-2')}>
            <span className="flex flex-wrap gap-1">
              {(inGroup ? rest : valid).map((o) => {
                const val = v.options[o.title];
                const sw = COLOUR.test(o.title) ? swatch(val ?? '') : null;
                return <span key={o.title} className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5 text-[12px] font-medium text-ink" title={o.title}>
                  {sw && <span className="h-2.5 w-2.5 rounded-full border border-black/10" style={{ background: sw }} aria-hidden />}{val}</span>;
              })}
            </span>
            {!v.id && <span className="mt-0.5 block text-[11px] text-brand-dark">new</span>}
          </span>
          <span><Money value={v.price} onChange={(x) => onSet(v.key, { price: x })} label={`${v.title} price`} invalid={tried && n(v.price) === null} />
            {m !== null && <span className={clsx('mt-0.5 block text-[11px]', m < 0 ? 'text-red-600' : 'text-ink-faint')}>{m}% margin</span>}</span>
          <span><Money value={v.compare_at_price} onChange={(x) => onSet(v.key, { compare_at_price: x })} label={`${v.title} compare-at price`} />
            {sale && <span className="mt-0.5 block text-[11px] font-medium text-[#3F7A0A]">on sale</span>}</span>
          <Money value={v.cost_price} onChange={(x) => onSet(v.key, { cost_price: x })} label={`${v.title} cost`} />
          <span className="min-w-0"><Input value={v.sku} placeholder={skuFor(prefix, valid.map((o) => v.options[o.title] ?? ''))} aria-label={`${v.title} SKU`}
            onChange={(e) => onSet(v.key, { sku: e.target.value })} className={clsx('font-mono !text-[12px]', (codes.dupSku(v) || codes.takenSku(v)) && '!border-red-300 !bg-red-50/40')} />
            <CodeNote taken={codes.takenSku(v)} dup={codes.dupSku(v)} /></span>
          <span className="min-w-0"><span className="relative block"><Input value={v.barcode} placeholder="—" aria-label={`${v.title} barcode`} inputMode="numeric"
            onChange={(e) => onSet(v.key, { barcode: e.target.value.replace(/\s+/g, '') })} className={clsx('font-mono !pr-6 !text-[12px]', (bc?.problem || codes.dupBar(v) || codes.takenBar(v)) && '!border-red-300 !bg-red-50/40')} />
            {bc && !bc.problem && !codes.dupBar(v) && !codes.takenBar(v) && <span title={`A valid ${FORMAT_NAME[bc.format]}`} className="absolute right-2 top-1/2 -translate-y-1/2 text-[12px] font-bold text-[#3F7A0A]">✓</span>}</span>
            <CodeNote problem={bc?.problem} taken={codes.takenBar(v)} dup={codes.dupBar(v)} /></span>
          <StockCell v={v} made={made} compact onSet={(p) => onSet(v.key, p)} onRestock={v.id ? () => onRestock(v) : undefined} onCount={v.id ? () => onCount(v) : undefined} />
          <span className="flex justify-center pt-2"><MiniSwitch on={v.manage_inventory} disabled={made} label={`${v.title}: track stock`}
            onChange={(x) => (x || !(v.stock_on_hand ?? 0) || confirm(`Stop tracking ${v.title}? Its ${v.stock_on_hand} on hand stay recorded, but it sells without limit.`)) && onSet(v.key, { manage_inventory: x })} /></span>
          <span className="flex justify-center pt-2"><MiniSwitch on={v.allow_backorder} disabled={made || !v.manage_inventory} label={`${v.title}: sell when out of stock (backorder)`} onChange={(x) => onSet(v.key, { allow_backorder: x })} /></span>
          <button type="button" onClick={() => setOpen(expanded ? null : v.key)} aria-expanded={expanded} title="More: weight, low-stock level, barcode, remove"
            className={clsx('mt-1 flex h-7 w-6 items-center justify-center rounded-md text-ink-mute transition hover:bg-slate-100 hover:text-ink', expanded && 'bg-slate-100 text-ink')}>
            <svg viewBox="0 0 20 20" className={clsx('h-4 w-4 transition-transform', expanded && 'rotate-180')} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="m6 8 4 4 4-4" /></svg>
          </button>
        </div>
        {expanded && (
          <div className="flex flex-wrap items-end gap-x-5 gap-y-3 px-3 pb-3 pl-[3.25rem]">
            <VariantMore v={v} made={made} onSet={(p) => onSet(v.key, p)} noSwitches />
            {v.barcode.trim() && !bc?.problem && <div className="rounded-lg border border-line bg-white px-2 py-1"><BarcodePicture value={v.barcode.trim()} className="h-14" /></div>}
            <button type="button" onClick={() => onRemove(v)} className="ml-auto rounded-lg px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50">Remove this variant</button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-2">
      {/* Tools: prices for many at once, SKUs, barcodes; stock tracking and backorders for all */}
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="relative">
          <Button size="sm" onClick={() => setBulkOpen((x) => !x)} aria-expanded={bulkOpen}>Set prices…</Button>
          {bulkOpen && (
            <div className="absolute left-0 top-full z-30 mt-1 w-[19rem] space-y-2 rounded-xl border border-line bg-white p-3 text-ink shadow-xl">
              <label className="flex items-center justify-between gap-2 text-xs font-medium text-ink-soft">For
                <select value={bulk.scope} onChange={(e) => setBulk({ ...bulk, scope: e.target.value })} aria-label="Which variants"
                  className="min-w-0 flex-1 rounded-md border border-line bg-white py-1 pl-2 pr-6 text-xs font-medium text-ink outline-none focus:border-brand">
                  <option value="all">all {variants.length} variants</option>
                  {valid.flatMap((o) => o.values.map((x) => <option key={`${o.title}${x}`} value={`${o.title}\u0001${x}`}>every {o.title.toLowerCase()} {x}</option>))}
                </select></label>
              <div className="grid grid-cols-3 gap-1.5">
                <Money value={bulk.price} onChange={(x) => setBulk({ ...bulk, price: x })} placeholder="Price" label="Price for these" />
                <Money value={bulk.compare_at_price} onChange={(x) => setBulk({ ...bulk, compare_at_price: x })} placeholder="Was" label="Compare-at price for these" />
                <Money value={bulk.cost_price} onChange={(x) => setBulk({ ...bulk, cost_price: x })} placeholder="Cost" label="Cost for these" />
              </div>
              {!made && variants.some((v) => !v.id && v.manage_inventory) && <Input type="number" min={0} value={bulk.initial_stock} placeholder="Opening stock (new ones)" aria-label="Opening stock for these (new ones)"
                onChange={(e) => setBulk({ ...bulk, initial_stock: e.target.value })} />}
              <Button size="sm" variant="primary" className="w-full" onClick={applyBulk} disabled={!['price', 'compare_at_price', 'cost_price', 'initial_stock'].some((f) => bulk[f as keyof typeof bulk].trim() !== '')}>Apply to {scoped.length}</Button>
            </div>
          )}
        </div>
        <span className="flex items-center gap-1">
          <Input value={skuPrefixValue} placeholder={skuPrefix(title)} onChange={(e) => setSkuPrefix(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, ''))} aria-label="SKU prefix" title="SKU prefix" className="!h-8 !w-20 !py-0 font-mono !text-xs uppercase" />
          <Button size="sm" onClick={fillSkus} title={`Fill SKUs: ${skuFor(prefix, valid.map((o) => o.values[0] ?? ''))}…`}>Fill SKUs</Button>
          <Info>Blank SKUs are made on save from the prefix and each value's code ({skuFor(prefix, valid.map((o) => o.values[0] ?? ''))}), kept unique. Type your own if you have them.</Info>
        </span>
        <Button size="sm" loading={making} disabled={!noBarcode} onClick={fillBarcodes} title="EAN-13 barcodes in the in-store range (20…), never used before">
          {noBarcode ? `Make ${noBarcode} barcode${noBarcode > 1 ? 's' : ''}` : 'All have barcodes'}</Button>
        {!made && (
          <span className="ml-auto flex items-center gap-3 rounded-lg bg-slate-50 px-2.5 py-1 text-xs font-medium text-ink-soft">
            <span className="flex items-center gap-1.5"><MiniSwitch on={tracked === variants.length} mixed={tracked > 0 && tracked < variants.length} label="Track stock for every variant"
              onChange={(x) => (x || !variants.some((v) => (v.stock_on_hand ?? 0) > 0) || confirm('Stop tracking stock for every variant? What\'s on hand stays recorded, but they sell without limit.')) && setAll(variants, { manage_inventory: x })} />
              Track stock<Info>Counted in the stock books (inventory): sales take units off, restocks add them. Off: sells without limit, still in sales, profit and reports.</Info></span>
            <span className="flex items-center gap-1.5"><MiniSwitch on={backs === variants.length && !!tracked} mixed={backs > 0 && backs < variants.length} disabled={!tracked} label="Allow backorders for every variant"
              onChange={(x) => setAll(variants.filter((v) => v.manage_inventory), { allow_backorder: x })} />
              Backorders<Info>Sell when out of stock: orders are taken beyond what's on the shelf, and wait for stock.</Info></span>
          </span>
        )}
      </div>

      {/* The table */}
      <div className="overflow-x-auto rounded-xl border border-line bg-white">
        <div className="min-w-[60rem]">
          <div className={clsx('grid items-center gap-2 bg-[#F3F2ED] px-3 py-2', COLS, head)}>
            <span /><span>{by ? `By ${by.title.toLowerCase()}` : 'Variant'} · {variants.length}</span><span>Price</span><span>Was</span><span>Cost</span><span>SKU</span><span>Barcode</span><span>Stock</span>
            <span className="text-center normal-case tracking-normal" title="Track stock">Track</span><span className="text-center normal-case tracking-normal" title="Sell when out of stock">Backorder</span><span />
          </div>
          {groups.map((g) => {
            if (!by) return g.vs.map((v) => row(v, false));
            const fold = folded[g.val] ?? false;
            const img = same1(g.vs.map((v) => v.image_url));
            const free = g.vs.filter((v) => v.id && v.manage_inventory).reduce((a, v) => a + ((v.stock_on_hand ?? 0) - (v.stock_reserved ?? 0)), 0);
            const gTracked = g.vs.filter((v) => v.manage_inventory).length, gBacks = g.vs.filter((v) => v.allow_backorder).length;
            const sw = COLOUR.test(by.title) ? swatch(g.val) : null;
            return (
              <div key={g.val} className="border-t border-line first:border-t-0">
                {/* The group: one photo, prices for all of it, its stock and switches */}
                <div className={clsx('grid items-center gap-2 bg-slate-50/80 px-3 py-2', COLS)}>
                  <ImagePick value={img ?? null} mixed={img === undefined && g.vs.some((v) => v.image_url)} images={images} onUpload={onAddImage}
                    onPick={(url) => setAll(g.vs, { image_url: url })} label={`Photo for every ${g.val}`} />
                  <button type="button" onClick={() => setFolded({ ...folded, [g.val]: !fold })} aria-expanded={!fold} className="flex min-w-0 items-center gap-1.5 text-left">
                    <svg viewBox="0 0 20 20" className={clsx('h-3.5 w-3.5 shrink-0 text-ink-mute transition-transform', !fold && 'rotate-90')} fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="m8 5 5 5-5 5" /></svg>
                    {sw && <span className="h-3 w-3 shrink-0 rounded-full border border-black/10" style={{ background: sw }} aria-hidden />}
                    <span className="min-w-0 leading-tight">
                      <span className="block truncate text-sm font-semibold text-ink" title={g.val}>{g.val}</span>
                      <span className="block text-[11px] text-ink-mute">{g.vs.length} variant{g.vs.length > 1 ? 's' : ''}</span>
                    </span>
                  </button>
                  {(['price', 'compare_at_price', 'cost_price'] as const).map((f) => (
                    <Money key={f} value={same1(g.vs.map((v) => v[f])) ?? ''} placeholder={g.vs.some((v) => v[f]) ? 'mixed' : f === 'compare_at_price' ? '—' : ''}
                      onChange={(x) => setAll(g.vs, { [f]: x })} label={`${f === 'price' ? 'Price' : f === 'cost_price' ? 'Cost' : 'Compare-at price'} for every ${g.val}`} />
                  ))}
                  <span className="col-span-2 text-[11px] text-ink-faint">{fold ? g.vs.map((v) => rest.map((o) => v.options[o.title]).join(' ')).join(' · ') : ''}</span>
                  <span className="text-xs text-ink-mute">{made ? '' : g.vs.some((v) => v.id && v.manage_inventory) ? <><b className="font-semibold text-ink">{free}</b> free</> : ''}</span>
                  <span className="flex justify-center"><MiniSwitch on={gTracked === g.vs.length} mixed={gTracked > 0 && gTracked < g.vs.length} disabled={made} label={`Track stock for every ${g.val}`}
                    onChange={(x) => setAll(g.vs, { manage_inventory: x })} /></span>
                  <span className="flex justify-center"><MiniSwitch on={gBacks === g.vs.length && !!gTracked} mixed={gBacks > 0 && gBacks < g.vs.length} disabled={made || !gTracked} label={`Backorders for every ${g.val}`}
                    onChange={(x) => setAll(g.vs.filter((v) => v.manage_inventory), { allow_backorder: x })} /></span>
                  <span />
                </div>
                {!fold && g.vs.map((v) => row(v, true))}
              </div>
            );
          })}
        </div>
      </div>
      {excludedCount > 0 && (
        <p className="text-xs text-ink-mute">{excludedCount} combination{excludedCount > 1 ? 's are' : ' is'} not sold. <button type="button" onClick={onRestoreAll} className="font-medium text-brand hover:underline">Add {excludedCount > 1 ? 'them' : 'it'} back</button></p>
      )}
    </div>
  );
}

// The settings most variants never need: weight, the low-stock level (and, for a single product, how stock is kept).
export function VariantMore({ v, made, onSet, noSwitches }: { v: VariantDraft; made: boolean; onSet: (p: Partial<VariantDraft>) => void; noSwitches?: boolean }) {
  const has = (v.stock_on_hand ?? 0) !== 0;
  return (
    <>
      <label className="block w-24"><span className="mb-1 flex items-center gap-1 text-xs font-medium text-ink-soft">Weight <span className="text-ink-faint">(g)</span></span>
        <Input type="number" min={0} value={v.weight_grams} placeholder="—" onChange={(e) => onSet({ weight_grams: e.target.value })} /></label>
      {!made && <>
        <label className="block w-28"><span className="mb-1 flex items-center gap-1 text-xs font-medium text-ink-soft">Low stock at <Info>Shown in amber, and in Low stock, when this many or fewer are free to sell.</Info></span>
          <Input type="number" min={0} value={v.low_stock_threshold} disabled={!v.manage_inventory} onChange={(e) => onSet({ low_stock_threshold: e.target.value })} /></label>
        {!noSwitches && <div className="space-y-1.5 pb-0.5">
          <Toggle checked={v.manage_inventory} onChange={(x) => (x || !has || confirm(`Stop tracking stock? Its ${v.stock_on_hand} on hand stay recorded, but it sells without limit.`)) && onSet({ manage_inventory: x })}
            label={<span className="flex items-center gap-1">Track stock<Info>Counted in the stock books (inventory): sales take units off, restocks add them. Off: sells without limit, still counted in sales, profit and reports.</Info></span>} />
          <Toggle checked={v.allow_backorder} disabled={!v.manage_inventory} onChange={(x) => onSet({ allow_backorder: x })}
            label={<span className="flex items-center gap-1">Allow backorders<Info>Sell when out of stock: orders are taken beyond what's on the shelf, and wait for stock.</Info></span>} />
        </div>}
      </>}
    </>
  );
}

// One price and stock: the simple product's panel (the same fields as one row of the table, laid out).
export function SimplePricing({ productId, title, v, made, onSet, onRestock, onCount, skuPrefixValue, tried }: {
  productId: string | null; title: string; v: VariantDraft; made: boolean; onSet: (p: Partial<VariantDraft>) => void; tried?: boolean;
  onRestock: () => void; onCount: () => void; skuPrefixValue: string;
}) {
  const codes = useTakenCodes(productId, [v]);
  const [making, setMaking] = useState(false);
  const m = margin(v.price, v.cost_price);
  const bc = v.barcode.trim() ? barcodeInfo(v.barcode.trim()) : null;
  const sale = n(v.compare_at_price) !== null && n(v.price) !== null && n(v.compare_at_price)! > n(v.price)!;
  const lab = (t: ReactNode, info?: ReactNode) => <span className="mb-1 flex items-center gap-1 text-xs font-medium text-ink-soft">{t}{info && <Info>{info}</Info>}</span>;
  const prefix = skuPrefixValue || skuPrefix(title);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2.5">
        <label className="block">{lab('Price')}<Money value={v.price} onChange={(x) => onSet({ price: x })} label="Price" invalid={tried && n(v.price) === null} />
          {sale && <span className="mt-1 block text-[11px] font-medium text-[#3F7A0A]">On sale · {Math.round((1 - n(v.price)! / n(v.compare_at_price)!) * 100)}% off</span>}</label>
        <label className="block">{lab('Was', 'The old price, shown crossed out beside the price when it\'s higher: a sale.')}<Money value={v.compare_at_price} onChange={(x) => onSet({ compare_at_price: x })} label="Compare-at price" placeholder="—" /></label>
        <label className="block">{lab('Cost', 'What one costs you. Profit uses the actual cost of each restock (FIFO); this is the fallback, and the cost of opening stock.')}
          <Money value={v.cost_price} onChange={(x) => onSet({ cost_price: x })} label="Cost per item" />
          {m !== null && <span className={clsx('mt-1 block text-[11px]', m < 0 ? 'text-red-600' : 'text-ink-mute')}>{m}% margin · {taka(n(v.price)! - (n(v.cost_price) ?? 0))} each</span>}</label>
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <label className="block">{lab('SKU', <>Your code for it, unique across the shop. Left blank, one is made on save: <b>{prefix}</b>.</>)}
          <Input value={v.sku} placeholder={prefix} onChange={(e) => onSet({ sku: e.target.value })} className={clsx('font-mono', (codes.dupSku(v) || codes.takenSku(v)) && '!border-red-300')} />
          <CodeNote taken={codes.takenSku(v)} /></label>
        <div className="block">{lab('Barcode', 'The code scanned at the counter or in the stockroom: its EAN or UPC (printed on the box), or one made here.')}
          <div className="flex gap-1.5">
            <Input value={v.barcode} placeholder="EAN, UPC or your own" inputMode="numeric" onChange={(e) => onSet({ barcode: e.target.value.replace(/\s+/g, '') })}
              className={clsx('font-mono', (bc?.problem || codes.takenBar(v)) && '!border-red-300')} />
            {!v.barcode.trim() && <Button type="button" loading={making} onClick={async () => { setMaking(true); try { onSet({ barcode: (await newBarcodes(1))[0] }); } finally { setMaking(false); } }}>Make one</Button>}
          </div>
          <CodeNote problem={bc?.problem} taken={codes.takenBar(v)} />
        </div>
      </div>
      {bc && !bc.problem && <span className="flex items-center gap-2"><span className="rounded-md border border-line bg-white px-1.5 py-1"><BarcodePicture value={v.barcode.trim()} className="h-11" /></span>
        <span className="text-[11px] text-ink-mute">{FORMAT_NAME[bc.format]}</span></span>}
      <div className="rounded-xl border border-line bg-slate-50/60 p-3">
        <div className="flex flex-wrap items-start gap-x-5 gap-y-3">
          <div className="min-w-[9rem]">
            {lab(v.id ? 'In stock' : 'Opening stock', v.id ? 'Changed only through Restock (units in, with their cost) and Count (the shelf counted, or units written off), so every unit has a record.' : 'What\'s on the shelf now. Recorded as opening stock at the cost; after this, Restock and Count change it.')}
            <StockCell v={v} made={made} onSet={onSet} onRestock={onRestock} onCount={onCount} />
          </div>
          <VariantMore v={v} made={made} onSet={onSet} />
        </div>
      </div>
    </div>
  );
}
