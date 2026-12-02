// Goods back with us: what came back and in what condition, line by line: back on the shelf, or written off as
// damaged. A parcel that didn't go through: then the order is cancelled (or it goes out again). Opened from the list
// (Coming back, Issues), the order page, and anywhere else something comes back.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { ContentDialog } from '../../components/ContentDialog.tsx';
import { Button, ErrorNote, Spinner, clsx } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { label } from '../../lib/format.ts';

export type CondLine = { key: string; title: string; variant_title: string | null; thumbnail: string | null; quantity: number; note?: string };

// Each line: how many came back damaged (written off); the rest go back on the shelf.
export function ConditionRows({ lines, damaged, set }: { lines: CondLine[]; damaged: Record<string, number>; set: (d: Record<string, number>) => void }) {
  const total = lines.reduce((n, l) => n + l.quantity, 0);
  const bad = lines.reduce((n, l) => n + (damaged[l.key] ?? 0), 0);
  const all = (on: boolean) => set(Object.fromEntries(lines.map((l) => [l.key, on ? l.quantity : 0])));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-mute">
        <span className="mr-auto">{bad ? <><b className="text-red-700">{bad} damaged</b> (written off) · {total - bad} back on the shelf</> : <>All {total} back on the shelf</>}</span>
        <button type="button" className={clsx('rounded-md px-2 py-0.5 font-medium', !bad ? 'bg-[#EAF9D6] text-[#2F5B06]' : 'hover:bg-slate-100')} onClick={() => all(false)}>All good</button>
        <button type="button" className={clsx('rounded-md px-2 py-0.5 font-medium', bad === total ? 'bg-red-50 text-red-700' : 'hover:bg-slate-100')} onClick={() => all(true)}>All damaged</button>
      </div>
      <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-white">
        {lines.map((l) => {
          const d = damaged[l.key] ?? 0;
          return (
            <div key={l.key} className={clsx('flex flex-wrap items-center gap-2.5 px-2.5 py-2', d > 0 && 'bg-red-50/40')}>
              {l.thumbnail ? <img src={l.thumbnail} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" /> : <span className="h-9 w-9 shrink-0 rounded-lg bg-slate-100" />}
              <span className="min-w-[9rem] flex-1 text-sm">
                <span className="block font-medium text-ink">{l.quantity} × {l.title}{l.variant_title && <span className="font-normal text-ink-mute"> · {l.variant_title}</span>}</span>
                {l.note && <span className="block text-xs text-ink-mute">{l.note}</span>}
              </span>
              {l.quantity === 1 ? (
                <span role="group" className="inline-flex gap-0.5 rounded-lg border border-line bg-white p-0.5 text-[13px]">
                  <button type="button" aria-pressed={!d} onClick={() => set({ ...damaged, [l.key]: 0 })} className={clsx('rounded-md px-2.5 py-1', !d ? 'bg-brand-lime font-semibold text-brand-limeFg' : 'text-ink-soft hover:bg-slate-100')}>Good</button>
                  <button type="button" aria-pressed={!!d} onClick={() => set({ ...damaged, [l.key]: 1 })} className={clsx('rounded-md px-2.5 py-1', d ? 'bg-red-600 font-semibold text-white' : 'text-ink-soft hover:bg-slate-100')}>Damaged</button>
                </span>
              ) : (
                <label className="flex items-center gap-1.5 text-xs text-ink-mute">Damaged
                  <input type="number" min={0} max={l.quantity} value={d} aria-label={`Damaged, of ${l.quantity}`}
                    onChange={(e) => set({ ...damaged, [l.key]: Math.max(0, Math.min(l.quantity, Math.round(Number(e.target.value) || 0))) })}
                    className="w-14 rounded-lg border border-line px-2 py-1 text-right text-sm tabular-nums outline-none focus:border-brand" />of {l.quantity}</label>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

type Detail = { order: {
  id: string; display_id: number; status: string;
  items: { id: string; title: string; variant_title: string | null; thumbnail: string | null }[];
  parcels: { id: string; status: string; courier: string; consignment_id: string | null; items: { order_item_id: string; quantity: number }[] }[];
  returns: { id: string; status: string; kind: string; write_off: boolean; refund_amount: number | string; items: { order_item_id: string; quantity: number; variant_id?: string | null }[] }[];
} };

export function ReceiveDialog({ orderId, onClose, onDone }: { orderId: string | null; onClose: () => void; onDone?: (said: string) => void }) {
  if (!orderId) return null;
  return <Receive key={orderId} orderId={orderId} onClose={onClose} onDone={onDone} />;
}

function Receive({ orderId, onClose, onDone }: { orderId: string; onClose: () => void; onDone?: (said: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['order', orderId], queryFn: () => api<Detail>(`/admin/orders/${orderId}`) });
  const o = q.data?.order;
  const parcels = o?.parcels.filter((p) => p.status === 'returning') ?? [];
  // Part of the order reached them (or is still on its way): what comes back is taken off it, not the whole order cancelled.
  const partDelivered = !!o?.parcels.some((p) => p.status === 'delivered' || p.status === 'shipped');
  // (A parcel still on its way back, not ticked as arrived, counts too: the order isn't over yet.)
  const returns = o?.returns.filter((r) => r.status === 'requested') ?? [];
  const itemOf = (id: string) => o?.items.find((i) => i.id === id);
  const groups = [
    ...parcels.map((p) => ({ id: p.id, kind: 'parcel' as const, title: `Parcel${p.consignment_id ? ` · ${label(p.courier)} ${p.consignment_id}` : ''}`, write_off: false, refund: 0,
      lines: p.items.map((l) => ({ ...l, variant_id: null as string | null | undefined })) })),
    ...returns.map((r) => ({ id: r.id, kind: 'return' as const, title: r.kind === 'wrong_item' ? 'Wrong product sent, coming back' : r.kind === 'damaged' ? 'Damaged, coming back' : r.kind === 'exchange' ? 'Exchanged, coming back' : 'Return',
      write_off: r.write_off, refund: Number(r.refund_amount), lines: r.items })),
  ];
  const [damaged, setDamaged] = useState<Record<string, number>>({});
  const [then, setThen] = useState<'cancel' | 'resend'>('cancel');
  // Several things on their way back: only what has arrived is received (all ticked to start with).
  const [skip, setSkip] = useState<Record<string, boolean>>({});
  const arrived = groups.filter((g) => !skip[g.id]);
  const otherOut = partDelivered || parcels.some((p) => skip[p.id]);
  // Goods returned as damaged start as damaged; everything else as good.
  useEffect(() => {
    if (!o) return;
    setDamaged(Object.fromEntries(groups.flatMap((g) => g.lines.map((l) => [`${g.id}:${l.order_item_id}`, g.write_off ? l.quantity : 0]))));
  }, [o?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: async () => {
      for (const g of arrived) {
        const bad = g.lines.map((l) => ({ order_item_id: l.order_item_id, quantity: damaged[`${g.id}:${l.order_item_id}`] ?? 0 })).filter((l) => l.quantity > 0);
        if (g.kind === 'parcel') await post(`/admin/parcels/${g.id}/receive_return`, { then, damaged: bad });
        else await post(`/admin/returns/${g.id}/receive`, { damaged: bad });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['order', orderId] }); qc.invalidateQueries({ queryKey: ['orders'] }); qc.invalidateQueries({ queryKey: ['processing'] });
      const bad = arrived.flatMap((g) => g.lines.map((l) => damaged[`${g.id}:${l.order_item_id}`] ?? 0)).reduce((n, x) => n + x, 0);
      const back = arrived.some((g) => g.kind === 'parcel');
      onDone?.(`#${o!.display_id}: received back${bad ? `, ${bad} written off as damaged` : ''}${back ? (then === 'resend' ? ', to send again' : otherOut ? ', taken off the order' : ', order cancelled') : ''}`);
      onClose();
    },
  });
  const refund = groups.reduce((n, g) => n + g.refund, 0);
  return (
    <ContentDialog label="Received back" onClose={() => !save.isPending && onClose()} maxWidth={640}>
      <header className="flex shrink-0 items-center gap-2.5 bg-[#151517] px-4 py-2.5 text-white">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-teal-400/15 text-teal-200" aria-hidden>↩</span>
        <div className="min-w-0"><h2 className="text-[15px] font-bold leading-tight tracking-tight">Received back{o ? ` · #${o.display_id}` : ''}</h2>
          <p className="text-xs text-zinc-400">What came back, and in what condition</p></div>
        <button onClick={onClose} className="ml-auto rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white" aria-label="Close">✕</button>
      </header>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        {q.error ? <ErrorNote error={q.error} /> : !o ? <Spinner /> : !groups.length ? <p className="py-6 text-center text-sm text-ink-mute">Nothing is on its way back on this order.</p> : groups.map((g) => (
          <section key={g.id} className={clsx('space-y-2', skip[g.id] && 'opacity-50')}>
            <div className="flex items-center gap-2">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-ink-mute">{g.title}</h4>
              {groups.length > 1 && <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-xs text-ink-soft">
                <input type="checkbox" className="accent-brand" checked={!skip[g.id]} onChange={(e) => setSkip({ ...skip, [g.id]: !e.target.checked })} />Arrived</label>}
            </div>
            <ConditionRows damaged={damaged} set={setDamaged} lines={g.lines.map((l) => {
              const i = itemOf(l.order_item_id);
              return { key: `${g.id}:${l.order_item_id}`, title: i?.title ?? 'Item', variant_title: i?.variant_title ?? null, thumbnail: i?.thumbnail ?? null, quantity: l.quantity,
                note: l.variant_id ? 'The product sent by mistake (it goes back on its own shelf)' : undefined };
            })} />
          </section>
        ))}
        {arrived.some((g) => g.kind === 'parcel') && (
          <section className="space-y-1.5">
            <h4 className="text-[11px] font-semibold uppercase tracking-wider text-ink-mute">Then</h4>
            {([['cancel', otherOut ? 'Take them off the order' : 'Cancel the order', otherOut ? 'The rest went to them (or is still out): these come off the order and its bill' : 'It didn\'t go through: what they paid shows as owed back, if anything'],
              ['resend', 'Send it again', 'It goes back to To pack, to go out again']] as const).map(([v, t, h]) => (
              <label key={v} className={clsx('flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2', then === v ? 'border-brand bg-white ring-2 ring-brand-lime/30' : 'border-line hover:bg-white')}>
                <input type="radio" name="then" className="mt-0.5 accent-brand" checked={then === v} onChange={() => setThen(v)} />
                <span><span className="block text-sm font-semibold">{t}</span><span className="block text-xs text-ink-mute">{h}</span></span>
              </label>
            ))}
          </section>
        )}
        {refund > 0 && <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-900">The money planned for when it's back is given now.</p>}
        <ErrorNote error={save.error} />
      </div>
      <footer className="flex shrink-0 justify-end gap-2 border-t border-line bg-white px-4 py-2.5">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={save.isPending} disabled={!arrived.length} onClick={() => save.mutate()}>Received</Button>
      </footer>
    </ContentDialog>
  );
}
