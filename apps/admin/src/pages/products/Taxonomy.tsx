// Categories (one level of sub-categories), collections and brands: how products are organised on the website.
// One window manages all three (opened from the products page); the same small form adds one from a product's
// window, where it's picked for that product straight away.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ContentDialog } from '../../components/ContentDialog.tsx';
import { Info } from '../../components/Info.tsx';
import { Button, ErrorNote, Input, Select, Spinner, Textarea, clsx } from '../../components/ui.tsx';
import { api, del, post, upload } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';

export type Kind = 'categories' | 'collections' | 'brands';
export type TaxRow = { id: string; name?: string; title?: string; handle: string; parent_id?: string | null; image_url?: string | null; logo_url?: string | null;
  description?: string | null; position: number; product_count: number };

export const KIND: Record<Kind, { one: string; many: string; icon: string; nameKey: 'name' | 'title'; imageKey: 'image_url' | 'logo_url'; tint: string; hint: string }> = {
  categories: { one: 'category', many: 'Categories', icon: '▦', nameKey: 'name', imageKey: 'image_url', tint: 'bg-sky-50 text-sky-700',
    hint: 'What it is (Vases, Lighting). A product can be in several; a category can sit inside another.' },
  collections: { one: 'collection', many: 'Collections', icon: '◈', nameKey: 'title', imageKey: 'image_url', tint: 'bg-purple-50 text-purple-700',
    hint: 'A themed set to feature (Eid Edit, New arrivals). A product is in one at most.' },
  brands: { one: 'brand', many: 'Brands', icon: 'Ⓑ', nameKey: 'name', imageKey: 'logo_url', tint: 'bg-amber-50 text-amber-800',
    hint: 'Who makes it. Shown on the product page, and customers can shop by brand.' },
};
export const nameOf = (kind: Kind, r: Partial<TaxRow>) => (kind === 'collections' ? r.title : r.name) ?? '';

export function useTaxonomy(kind: Kind) {
  return useQuery({ queryKey: ['taxonomy', kind], queryFn: async () => (await api<Record<Kind, TaxRow[]>>(`/admin/${kind}`))[kind] });
}

// Categories with their sub-categories right under them.
export function nested(rows: TaxRow[]) {
  const top = rows.filter((r) => !r.parent_id || !rows.some((p) => p.id === r.parent_id));
  return top.flatMap((t) => [{ row: t, depth: 0 }, ...rows.filter((r) => r.parent_id === t.id).map((r) => ({ row: r, depth: 1 }))]);
}

// ---------------------------------------------------------------- the manager window

export function TaxonomyDialog({ initial, onClose, onPick }: { initial: Kind; onClose: () => void; onPick?: (kind: Kind, row: TaxRow) => void }) {
  const [kind, setKind] = useState<Kind>(initial);
  const [edit, setEdit] = useState<Partial<TaxRow> | null>(null);
  const can = useCan();
  const qc = useQueryClient();
  const lists = { categories: useTaxonomy('categories'), collections: useTaxonomy('collections'), brands: useTaxonomy('brands') };
  const list = lists[kind];
  const k = KIND[kind];
  const remove = useMutation({ mutationFn: (id: string) => del(`/admin/${kind}/${id}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ['taxonomy'] }); qc.invalidateQueries({ queryKey: ['products'] }); } });
  const rows = kind === 'categories' ? nested(list.data ?? []) : (list.data ?? []).map((row) => ({ row, depth: 0 }));
  return (
    <ContentDialog label={k.many} onClose={() => (edit ? setEdit(null) : onClose())} maxWidth={720}>
      <header className="flex shrink-0 items-center gap-2.5 bg-[#151517] px-4 py-2.5 text-white">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/10 text-sm text-zinc-200" aria-hidden>{k.icon}</span>
        <div className="min-w-0"><h2 className="text-[15px] font-bold leading-tight tracking-tight">Organise products</h2>
          <p className="text-xs text-zinc-400">Categories, collections and brands</p></div>
        <button onClick={onClose} className="ml-auto rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white" aria-label="Close">✕</button>
      </header>
      <div className="flex shrink-0 items-center gap-1 border-b border-line bg-white px-3 pt-2">
        {(Object.keys(KIND) as Kind[]).map((x) => (
          <button key={x} type="button" onClick={() => { setKind(x); setEdit(null); }} aria-pressed={kind === x}
            className={clsx('-mb-px flex items-center gap-1.5 border-b-[3px] px-3 pb-2 pt-1 text-sm transition', kind === x ? 'border-obsidian font-semibold text-ink' : 'border-transparent text-ink-mute hover:text-ink')}>
            <span className={clsx('flex h-5 w-5 items-center justify-center rounded text-[11px]', KIND[x].tint)} aria-hidden>{KIND[x].icon}</span>{KIND[x].many}
            <span className="rounded-full bg-slate-100 px-1.5 text-[11px] font-semibold tabular-nums text-ink-soft">{lists[x].data?.length ?? '·'}</span>
          </button>
        ))}
        {can('products:write') && !edit && <Button size="sm" variant="primary" className="mb-1.5 ml-auto" onClick={() => setEdit({ position: 0 })}>+ New {k.one}</Button>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {edit ? (
          <TaxEditor kind={kind} row={edit} parents={kind === 'categories' ? (list.data ?? []).filter((c) => !c.parent_id && c.id !== edit.id) : []}
            onCancel={() => setEdit(null)} onSaved={() => setEdit(null)} />
        ) : list.isLoading ? <Spinner /> : !rows.length ? (
          <div className="flex flex-col items-center py-10 text-center">
            <span className={clsx('flex h-12 w-12 items-center justify-center rounded-2xl text-xl', k.tint)} aria-hidden>{k.icon}</span>
            <p className="mt-3 font-semibold">No {k.many.toLowerCase()} yet</p>
            <p className="mt-1 max-w-sm text-sm text-ink-mute">{k.hint}</p>
            {can('products:write') && <Button variant="primary" className="mt-4" onClick={() => setEdit({ position: 0 })}>+ New {k.one}</Button>}
          </div>
        ) : (
          <>
            <p className="mb-3 flex items-center gap-1.5 text-xs text-ink-mute">{k.hint}{onPick && <span>Click one to see its products.</span>}</p>
            <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-white">
              {rows.map(({ row, depth }) => {
                const img = row[k.imageKey];
                return (
                  <div key={row.id} className={clsx('group flex items-center gap-3 px-3 py-2.5 transition', onPick && 'cursor-pointer hover:bg-slate-50', depth && 'pl-10')}
                    onClick={() => onPick && (onPick(kind, row), onClose())}>
                    {depth > 0 && <span className="-ml-5 text-ink-faint" aria-hidden>└</span>}
                    {img ? <img src={img} alt="" className={clsx('h-9 w-9 shrink-0 object-cover', kind === 'brands' ? 'rounded-full border border-line bg-white object-contain p-0.5' : 'rounded-lg')} />
                      : <span className={clsx('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-sm font-semibold', k.tint)} aria-hidden>{nameOf(kind, row).slice(0, 1).toUpperCase()}</span>}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-ink">{nameOf(kind, row)}</span>
                      <span className="block truncate text-xs text-ink-mute">/{row.handle}{row.description ? ` · ${row.description}` : ''}</span>
                    </span>
                    <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium tabular-nums text-ink-soft">{row.product_count} product{row.product_count === 1 ? '' : 's'}</span>
                    {can('products:write') && (
                      <span className="flex shrink-0 gap-1 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100" onClick={(e) => e.stopPropagation()}>
                        <Button size="sm" variant="ghost" onClick={() => setEdit(row)}>Edit</Button>
                        {can('products:delete') && <Button size="sm" variant="ghost" className="text-red-600" loading={remove.isPending && remove.variables === row.id}
                          onClick={() => confirm(`Delete ${k.one} "${nameOf(kind, row)}"? Its products stay, just without it.`) && remove.mutate(row.id)}>Delete</Button>}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
            <ErrorNote error={remove.error} />
          </>
        )}
      </div>
    </ContentDialog>
  );
}

// ---------------------------------------------------------------- one category, collection or brand

export function TaxEditor({ kind, row, parents, onCancel, onSaved }: { kind: Kind; row: Partial<TaxRow>; parents: TaxRow[]; onCancel: () => void; onSaved: (id: string) => void }) {
  const qc = useQueryClient();
  const k = KIND[kind];
  const [r, setR] = useState<Partial<TaxRow>>(row);
  const [uploading, setUploading] = useState(false);
  const save = useMutation({
    mutationFn: () => post<{ id?: string }>(r.id ? `/admin/${kind}/${r.id}` : `/admin/${kind}`, {
      [k.nameKey]: nameOf(kind, r).trim(), description: r.description?.trim() || null, [k.imageKey]: r[k.imageKey] || null, position: Number(r.position ?? 0),
      ...(kind === 'categories' ? { parent_id: r.parent_id || null } : {}) }),
    onSuccess: (x) => { qc.invalidateQueries({ queryKey: ['taxonomy'] }); qc.invalidateQueries({ queryKey: ['products-summary'] }); onSaved(r.id ?? x.id!); },
  });
  const pick = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try { const [f] = await upload(files, kind === 'brands' ? 'brands' : 'content'); setR((x) => ({ ...x, [k.imageKey]: f.url })); } finally { setUploading(false); }
  };
  const img = r[k.imageKey];
  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (nameOf(kind, r).trim()) save.mutate(); }}>
      <div className="flex gap-3">
        <label className={clsx('relative flex h-20 w-20 shrink-0 cursor-pointer items-center justify-center overflow-hidden border border-dashed border-slate-300 bg-white text-center text-[11px] text-ink-mute transition hover:border-brand hover:bg-brand-soft/30',
          kind === 'brands' ? 'rounded-full' : 'rounded-xl')} title={kind === 'brands' ? 'Logo' : 'Image'}>
          {img ? <img src={img} alt="" className={clsx('h-full w-full', kind === 'brands' ? 'object-contain p-1.5' : 'object-cover')} /> : uploading ? 'Uploading…' : <span>+ {kind === 'brands' ? 'Logo' : 'Image'}</span>}
          <input type="file" accept="image/*" className="hidden" onChange={(e) => pick(e.target.files)} />
        </label>
        <div className="min-w-0 flex-1 space-y-2">
          <Input autoFocus placeholder={`${k.one[0].toUpperCase()}${k.one.slice(1)} name`} value={nameOf(kind, r)} onChange={(e) => setR({ ...r, [k.nameKey]: e.target.value })} className="!text-base font-medium" />
          {kind === 'categories' && (
            <Select value={r.parent_id ?? ''} onChange={(e) => setR({ ...r, parent_id: e.target.value || null })} aria-label="Inside">
              <option value="">Top level</option>{parents.map((c) => <option key={c.id} value={c.id}>Inside {c.name}</option>)}
            </Select>
          )}
        </div>
      </div>
      <Textarea rows={2} placeholder="Description (optional, shown on its page)" value={r.description ?? ''} onChange={(e) => setR({ ...r, description: e.target.value })} className="!min-h-[56px]" />
      <div className="flex items-center gap-2 text-sm text-ink-mute">
        <span className="flex items-center gap-1">Order <Info>Lower comes first wherever they're listed on the website.</Info></span>
        <Input type="number" className="!w-20" value={r.position ?? 0} onChange={(e) => setR({ ...r, position: Number(e.target.value) })} aria-label="Order" />
        {img && <button type="button" className="ml-auto text-xs text-red-600 hover:underline" onClick={() => setR({ ...r, [k.imageKey]: null })}>Remove {kind === 'brands' ? 'logo' : 'image'}</button>}
      </div>
      <ErrorNote error={save.error} />
      <div className="flex justify-end gap-2 border-t border-line pt-3">
        <Button type="button" onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" loading={save.isPending} disabled={!nameOf(kind, r).trim() || uploading}>{r.id ? 'Save' : `Add ${k.one}`}</Button>
      </div>
    </form>
  );
}

// A new one from a product's window: a small window of its own; what's added is picked for the product.
export function QuickAdd({ kind, onClose, onAdded }: { kind: Kind; onClose: () => void; onAdded: (id: string) => void }) {
  const parents = useTaxonomy('categories');
  return (
    <ContentDialog label={`New ${KIND[kind].one}`} onClose={onClose} maxWidth={460}>
      <header className="flex shrink-0 items-center gap-2.5 bg-[#151517] px-4 py-2.5 text-white">
        <span className={clsx('flex h-7 w-7 items-center justify-center rounded-lg text-sm', KIND[kind].tint)} aria-hidden>{KIND[kind].icon}</span>
        <h2 className="text-[15px] font-bold tracking-tight">New {KIND[kind].one}</h2>
        <button onClick={onClose} className="ml-auto rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white" aria-label="Close">✕</button>
      </header>
      <div className="p-4">
        <TaxEditor kind={kind} row={{ position: 0 }} parents={kind === 'categories' ? (parents.data ?? []).filter((c) => !c.parent_id) : []}
          onCancel={onClose} onSaved={(id) => { onAdded(id); onClose(); }} />
      </div>
    </ContentDialog>
  );
}
