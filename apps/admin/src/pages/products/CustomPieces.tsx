// Custom pieces: things made for an order, not kept in the catalog. A light log: a name and a usual price (a photo,
// a cost, a note if wanted), added ahead of time here or by any order that has one. The order form offers them by name.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ContentDialog } from '../../components/ContentDialog.tsx';
import { Info } from '../../components/Info.tsx';
import { Button, ErrorNote, Input, Spinner, Textarea } from '../../components/ui.tsx';
import { api, post, upload } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { ago, taka } from '../../lib/format.ts';
import { Money, margin } from './Variants.tsx';

export type Piece = { id: string; title: string; price: number; cost_price: number | null; image_url: string | null; note: string | null; created_at: string;
  archived_at: string | null; orders: number; units: number; revenue: number; last_at: string | null; last_price: number | null };

export const useCustomPieces = (q = '', archived = false) =>
  useQuery({ queryKey: ['custom-items', q, archived], queryFn: () => api<{ items: Piece[] }>('/admin/custom-items', { query: { q, archived: archived ? 'true' : undefined } }) });

export function CustomPieces({ q, onAdd }: { q: string; onAdd: () => void }) {
  const can = useCan();
  const list = useCustomPieces(q);
  const old = useCustomPieces(q, true);
  const [edit, setEdit] = useState<Piece | null>(null);
  const items = list.data?.items ?? [];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-purple-100 bg-purple-50/50 px-3.5 py-2.5 text-[13px] text-purple-950">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-purple-100 text-purple-700" aria-hidden>✂</span>
        <span className="min-w-0 flex-1">Made for an order, not kept in the catalog. Add one here ahead of time, or it's added by the first order that has it;
          the order form offers them by name.</span>
        {can('products:write') && <Button size="sm" variant="primary" onClick={onAdd}>+ Custom piece</Button>}
      </div>
      {list.isLoading ? <Spinner /> : !items.length ? (
        <div className="flex flex-col items-center rounded-xl border border-dashed border-line bg-white py-10 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-purple-50 text-xl text-purple-600" aria-hidden>✂</span>
          <p className="mt-3 font-semibold">{q ? 'No custom piece matches' : 'No custom pieces yet'}</p>
          <p className="mt-1 max-w-sm text-sm text-ink-mute">An engraved plaque, a name plate, a gift box: a name and a usual price is enough.</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-line bg-white shadow-sm">
          <div className="hidden grid-cols-[minmax(0,2fr)_6rem_5rem_5rem_7rem_7rem] gap-3 border-b border-line bg-[#F3F2ED] px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-ink-mute md:grid">
            <span>Piece</span><span>Usual price</span><span>Orders</span><span>Units</span><span>Sold for</span><span>Last ordered</span>
          </div>
          {items.map((c) => {
            const m = c.cost_price !== null ? margin(String(c.price), String(c.cost_price)) : null;
            return (
              <button key={c.id} type="button" onClick={() => setEdit(c)} disabled={!can('products:write')}
                className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-line px-4 py-2.5 text-left transition last:border-0 hover:bg-slate-50 md:grid-cols-[minmax(0,2fr)_6rem_5rem_5rem_7rem_7rem]">
                <span className="flex min-w-0 items-center gap-3">
                  {c.image_url ? <img src={c.image_url} alt="" className="h-10 w-10 shrink-0 rounded-lg border border-line object-cover" />
                    : <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-purple-50 text-purple-500" aria-hidden>✂</span>}
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-semibold text-ink">{c.title}</span>
                    <span className="block truncate text-xs text-ink-mute">{c.note || (c.orders ? `Added ${ago(c.created_at)}` : 'Not ordered yet')}</span>
                  </span>
                </span>
                <span className="text-right md:text-left"><span className="block text-sm font-semibold tabular-nums">{taka(c.price)}</span>
                  {m !== null && <span className="block text-[11px] text-ink-faint">{m}% margin</span>}
                  {c.last_price !== null && c.last_price !== c.price && <span className="block text-[11px] text-ink-mute">last {taka(c.last_price)}</span>}</span>
                <span className="hidden text-sm tabular-nums md:block">{c.orders || <span className="text-ink-faint">—</span>}</span>
                <span className="hidden text-sm tabular-nums md:block">{c.units || <span className="text-ink-faint">—</span>}</span>
                <span className="hidden text-sm tabular-nums md:block">{c.revenue ? taka(c.revenue) : <span className="text-ink-faint">—</span>}</span>
                <span className="hidden text-xs text-ink-mute md:block">{c.last_at ? ago(c.last_at) : '—'}</span>
              </button>
            );
          })}
        </div>
      )}
      {(old.data?.items.length ?? 0) > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-xs font-medium text-ink-mute hover:text-ink">{old.data!.items.length} archived</summary>
          <div className="mt-2 divide-y divide-line rounded-xl border border-line bg-white">
            {old.data!.items.map((c) => (
              <div key={c.id} className="flex items-center gap-3 px-4 py-2 text-ink-mute">
                <span className="flex-1 truncate">{c.title}</span><span className="text-xs tabular-nums">{c.orders} order{c.orders === 1 ? '' : 's'}</span>
                {can('products:write') && <Restore id={c.id} />}
              </div>
            ))}
          </div>
        </details>
      )}
      {edit && <PieceDialog piece={edit} onClose={() => setEdit(null)} />}
    </div>
  );
}

function Restore({ id }: { id: string }) {
  const qc = useQueryClient();
  const m = useMutation({ mutationFn: () => post(`/admin/custom-items/${id}`, { archived: false }), onSuccess: () => qc.invalidateQueries({ queryKey: ['custom-items'] }) });
  return <Button size="sm" variant="ghost" loading={m.isPending} onClick={() => m.mutate()}>Restore</Button>;
}

// Add or edit one: a name and a usual price; a photo, a cost and a note if wanted.
export function PieceDialog({ piece, onClose, onSaved }: { piece: Piece | null; onClose: () => void; onSaved?: (said: string) => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ title: piece?.title ?? '', price: piece ? String(piece.price) : '', cost_price: piece?.cost_price !== null && piece?.cost_price !== undefined ? String(piece.cost_price) : '',
    image_url: piece?.image_url ?? null as string | null, note: piece?.note ?? '' });
  const [busy, setBusy] = useState(false);
  const body = { title: f.title.trim(), price: Number(f.price || 0), cost_price: f.cost_price.trim() === '' ? null : Number(f.cost_price), image_url: f.image_url, note: f.note.trim() || null };
  const done = (said: string) => { qc.invalidateQueries({ queryKey: ['custom-items'] }); qc.invalidateQueries({ queryKey: ['products-summary'] }); onSaved?.(said); onClose(); };
  const save = useMutation({ mutationFn: () => post(piece ? `/admin/custom-items/${piece.id}` : '/admin/custom-items', body), onSuccess: () => done(`${piece ? 'Saved' : 'Added'} · ${body.title}`) });
  const archive = useMutation({ mutationFn: () => post(`/admin/custom-items/${piece!.id}`, { archived: true }), onSuccess: () => done(`Archived · ${piece!.title}`) });
  const m = f.cost_price ? margin(f.price, f.cost_price) : null;
  return (
    <ContentDialog label={piece ? piece.title : 'New custom piece'} onClose={onClose} maxWidth={480}>
      <header className="flex shrink-0 items-center gap-2.5 bg-[#151517] px-4 py-2.5 text-white">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-purple-400/20 text-purple-200" aria-hidden>✂</span>
        <h2 className="text-[15px] font-bold tracking-tight">{piece ? 'Custom piece' : 'New custom piece'}</h2>
        <button onClick={onClose} className="ml-auto rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white" aria-label="Close">✕</button>
      </header>
      <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); if (body.title && f.price) save.mutate(); }}>
        <div className="flex gap-3">
          <label className="relative flex h-20 w-20 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-xl border border-dashed border-slate-300 bg-white text-center text-[11px] text-ink-mute hover:border-brand hover:bg-brand-soft/20" title="Photo (optional)">
            {f.image_url ? <img src={f.image_url} alt="" className="h-full w-full object-cover" /> : busy ? 'Uploading…' : '+ Photo'}
            <input type="file" accept="image/*" className="hidden" onChange={async (e) => {
              const files = e.target.files; if (!files?.length) return;
              setBusy(true); try { const [u] = await upload(files, 'products'); setF((x) => ({ ...x, image_url: u.url })); } finally { setBusy(false); e.target.value = ''; }
            }} />
          </label>
          <div className="min-w-0 flex-1 space-y-2">
            <Input autoFocus placeholder="What it is (Engraved brass plaque)" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} className="!text-base font-medium" />
            <div className="grid grid-cols-2 gap-2">
              <Money value={f.price} onChange={(price) => setF({ ...f, price })} placeholder="Usual price" label="Usual price" />
              <Money value={f.cost_price} onChange={(cost_price) => setF({ ...f, cost_price })} placeholder="Cost (optional)" label="Cost" />
            </div>
            {m !== null && <span className="block text-[11px] text-ink-mute">{m}% margin</span>}
          </div>
        </div>
        <Textarea rows={2} placeholder="Note: size, material, what to ask the customer… (optional)" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} className="!min-h-[56px] !text-[13px]" />
        {piece && piece.orders > 0 && <p className="flex items-center gap-1 text-xs text-ink-mute">Ordered {piece.orders} time{piece.orders > 1 ? 's' : ''} · {piece.units} made · {taka(piece.revenue)}
          <Info>A new price applies to orders taken from now; past orders keep theirs.</Info></p>}
        <ErrorNote error={save.error ?? archive.error} />
        <div className="flex items-center gap-2 border-t border-line pt-3">
          {piece && <Button type="button" variant="ghost" className="text-ink-mute" loading={archive.isPending} onClick={() => archive.mutate()} title="Hidden from the log and the order form; its orders keep it">Archive</Button>}
          <Button type="button" className="ml-auto" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!body.title || !f.price || busy}>{piece ? 'Save' : 'Add piece'}</Button>
        </div>
      </form>
    </ContentDialog>
  );
}

// For the order form: custom pieces whose name has the text (the picker's second list).
export function usePieceSearch(q: string) {
  return useQuery({ queryKey: ['custom-items', 'pick', q], queryFn: () => api<{ items: Piece[] }>('/admin/custom-items', { query: { q, limit: 5 } }), enabled: q.trim().length >= 1 });
}
