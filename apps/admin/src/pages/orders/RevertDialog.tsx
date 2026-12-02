// Revert: the order's last step undone, as if it never happened (press again for the one before). The server works
// out what it would do (by doing it and rolling back), so what's shown here is exactly what happens: the stage it
// goes back to, the money and stock that change, and anything it can't undo from here.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ContentDialog } from '../../components/ContentDialog.tsx';
import { Info } from '../../components/Info.tsx';
import { Button, ErrorNote, Spinner, clsx } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { dateTime, label, taka } from '../../lib/format.ts';
import { STAGE_NAME, describeEvent } from './events.ts';

type Preview = {
  step: { id: number; at: string; by: string | null } | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  events: { kind: string; data: Record<string, any> }[];
  from: string; to: string | null; total: [number, number]; paid: [number, number];
  stock: { variant_id: string; title: string; on_hand: number; held: number }[];
  booking_left: { courier: string; consignment_id: string }[]; replacement_deleted: number[]; blocked: string | null;
};

export function RevertDialog({ orderId, displayId, onClose, onDone }: { orderId: string | null; displayId?: number; onClose: () => void; onDone?: (said: string) => void }) {
  if (!orderId) return null;
  return <Revert key={orderId} orderId={orderId} displayId={displayId} onClose={onClose} onDone={onDone} />;
}

const stageName = (s: string | null) => (s ? STAGE_NAME[s] ?? label(s) : '');
const signed = (n: number) => `${n > 0 ? '+' : '−'}${Math.abs(n)}`;

function Revert({ orderId, displayId, onClose, onDone }: { orderId: string; displayId?: number; onClose: () => void; onDone?: (said: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['revert', orderId], queryFn: () => api<Preview>(`/admin/orders/${orderId}/revert`), staleTime: 0, gcTime: 0 });
  const p = q.data;
  const save = useMutation({
    mutationFn: () => post(`/admin/orders/${orderId}/revert`, { step: p!.step!.id }),
    onSuccess: () => {
      for (const k of ['order', 'orders', 'processing', 'revert']) qc.invalidateQueries({ queryKey: [k] });
      onDone?.(`${displayId ? `#${displayId}: ` : ''}reverted, back to ${stageName(p!.to)}`);
      onClose();
    },
  });
  // What the step did, in the timeline's words (a note or a link sent isn't a step of its own).
  const did = [...new Set((p?.events ?? []).filter((e) => !['note', 'tracking_sent', 'invoice_sent', 'payment_after_expiry'].includes(e.kind)).map((e) => describeEvent(e.kind, e.data)))];
  const changes: { text: string; tone: 'money' | 'stock' | 'warn' }[] = [];
  if (p && !p.blocked) {
    if (p.total[0] !== p.total[1]) changes.push({ text: `Total ${taka(p.total[0])} → ${taka(p.total[1])}`, tone: 'money' });
    if (p.paid[0] !== p.paid[1]) changes.push({ text: `Paid ${taka(p.paid[0])} → ${taka(p.paid[1])}`, tone: 'money' });
    for (const s of p.stock) {
      if (s.on_hand) changes.push({ text: `${signed(s.on_hand)} on the shelf${s.title ? ` · ${s.title}` : ''}`, tone: 'stock' });
      if (s.held) changes.push({ text: `${signed(s.held)} held${s.title ? ` · ${s.title}` : ''}`, tone: 'stock' });
    }
    for (const n of p.replacement_deleted) changes.push({ text: `Replacement #${n} deleted`, tone: 'warn' });
    for (const b of p.booking_left) changes.push({ text: `Still booked with ${label(b.courier)} (${b.consignment_id}): cancel it there`, tone: 'warn' });
  }
  return (
    <ContentDialog label="Revert" onClose={() => !save.isPending && onClose()} maxWidth={520}>
      <header className="flex shrink-0 items-center gap-2.5 bg-[#151517] px-4 py-2.5 text-white">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-400/15 text-amber-200" aria-hidden>↶</span>
        <div className="min-w-0"><h2 className="text-[15px] font-bold leading-tight tracking-tight">Revert last step{displayId ? ` · #${displayId}` : ''}</h2>
          <p className="text-xs text-zinc-400">Back one step, as if it never happened</p></div>
        <button onClick={onClose} className="ml-auto rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white" aria-label="Close">✕</button>
      </header>
      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto p-4">
        {q.error ? <ErrorNote error={q.error} /> : !p ? <Spinner /> : (
          <>
            {p.step && (
              <section className="space-y-1">
                <h4 className="text-[11px] font-semibold uppercase tracking-wider text-ink-mute">Undoes</h4>
                <ul className="space-y-0.5 text-sm font-medium text-ink">{(did.length ? did : ['A change to the order']).map((d) => <li key={d}>{d}</li>)}</ul>
                <p className="text-xs text-ink-mute">{p.step.by ? `${p.step.by} · ` : ''}{dateTime(p.step.at)}</p>
              </section>
            )}
            {p.blocked ? (
              <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{p.blocked}</p>
            ) : (
              <>
                <div className="flex items-center gap-2 text-sm">
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-ink-soft line-through decoration-ink-faint">{stageName(p.from)}</span>
                  <span className="text-ink-faint" aria-hidden>→</span>
                  <span className="rounded-full bg-brand-lime px-2.5 py-0.5 font-semibold text-brand-limeFg">{stageName(p.to)}</span>
                </div>
                {changes.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {changes.map((c) => (
                      <span key={c.text} className={clsx('rounded-md px-2 py-0.5 text-xs font-medium',
                        c.tone === 'money' ? 'bg-sky-50 text-sky-900' : c.tone === 'stock' ? 'bg-slate-100 text-ink-soft' : 'bg-amber-50 text-amber-900')}>{c.text}</span>
                    ))}
                  </div>
                )}
              </>
            )}
          </>
        )}
        <ErrorNote error={save.error} />
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-line bg-white px-4 py-2.5">
        <span className="mr-auto flex items-center gap-1 text-xs text-ink-mute">What happens
          <Info side="top" wide>The order goes back exactly as it was before this step: stage, parcels, money, returns, flags and stock (its stock
            movements are removed, so stock and costs read as if it never happened). The step stays on the timeline, marked reverted. Press Revert
            again to go back another step. Messages already sent and courier bookings can't be undone from here.</Info></span>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={save.isPending} disabled={!p || !!p.blocked || !p.step} onClick={() => save.mutate()}>Revert</Button>
      </footer>
    </ContentDialog>
  );
}
