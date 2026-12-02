// Each product's journey after it was sold (from the server's journey): kept, coming back, back (good, or written off
// as damaged), exchanged or resent (the replacement's own stage, courier and consignment), never delivered; and the
// money that went back. On the order page and in Issues → Cases.
import { Link } from 'react-router-dom';
import { clsx } from '../../components/ui.tsx';
import { dateTime, label, taka } from '../../lib/format.ts';
import { RETURN_KIND, STAGE_NAME } from './events.ts';

export type JourneyStep =
  | { kind: 'kept'; quantity: number }
  | { kind: 'returned'; quantity: number; status: 'coming' | 'back' | 'called_off'; damaged: number; why: string; at: string; wrong: string | null }
  | { kind: 'not_delivered'; quantity: number; status: 'coming' | 'back'; damaged: number; at: string | null; why: string | null }
  | { kind: 'replacement'; quantity: number; resend: boolean; order_id: string; display_id: number; title: string; variant_title: string | null;
      stage: string; status: string; courier: string | null; consignment_id: string | null; parcel_status: string | null };
export type Journey = {
  open: boolean;
  items: { id: string; title: string; variant_title: string | null; thumbnail: string | null; quantity: number; delivered: number; steps: JourneyStep[] }[];
  money: { kind: 'refund' | 'credit' | 'due'; amount: number; note: string | null; at: string }[];
};

const COURIER: Record<string, string> = { steadfast: 'Steadfast', redx: 'RedX', pathao: 'Pathao', manual: 'own delivery' };
const chip = 'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold leading-4';

function Step({ s }: { s: JourneyStep }) {
  switch (s.kind) {
    case 'kept': return <span className={clsx(chip, 'bg-slate-100 text-ink-soft')}>✓ {s.quantity} kept</span>;
    case 'not_delivered': return (
      <span className={clsx(chip, s.status === 'coming' ? 'bg-teal-50 text-teal-700' : s.damaged ? 'bg-red-50 text-red-700' : 'bg-slate-100 text-ink-soft')} title={s.why ?? undefined}>
        ⤺ {s.quantity} not delivered · {s.status === 'coming' ? 'coming back' : s.damaged ? `back, ${s.damaged} written off` : 'back on the shelf'}
      </span>
    );
    case 'returned': return (
      <span className={clsx(chip, s.status === 'coming' ? 'bg-teal-50 text-teal-700' : s.status === 'called_off' ? 'bg-slate-100 text-ink-mute line-through' : s.damaged ? 'bg-red-50 text-red-700' : 'bg-[#EAF9D6] text-[#2F5B06]')}
        title={`${RETURN_KIND[s.why] ?? label(s.why)} · ${dateTime(s.at)}`}>
        ↩ {s.quantity} {s.status === 'coming' ? 'coming back' : s.status === 'called_off' ? 'return called off' : s.damaged ? `back, ${s.damaged} written off` : 'back on the shelf'}
        {s.wrong && <span className="font-normal">(was {s.wrong})</span>}
      </span>
    );
    case 'replacement': {
      const done = ['delivered', 'settled', 'closed'].includes(s.stage);
      return (
        <span className={clsx(chip, s.stage === 'cancelled' ? 'bg-slate-100 text-ink-mute line-through' : done ? 'bg-[#EAF9D6] text-[#2F5B06]' : 'bg-sky-50 text-sky-700')}>
          {s.resend ? '➜ Resent' : '⇄ Exchanged'} → <Link to={`/orders/${s.order_id}`} onClick={(e) => e.stopPropagation()} className="underline decoration-dotted underline-offset-2">#{s.display_id}</Link>
          <span className="font-normal">{s.quantity} × {s.title}{s.variant_title ? ` · ${s.variant_title}` : ''}</span>
          · {s.stage === 'cancelled' ? 'cancelled' : STAGE_NAME[s.stage] ?? label(s.stage)}
          {s.consignment_id && !done && <span className="font-normal">({COURIER[s.courier ?? ''] ?? s.courier} {s.consignment_id})</span>}
        </span>
      );
    }
  }
}

export function JourneyView({ j, compact }: { j: Journey; compact?: boolean }) {
  const items = j.items.filter((i) => i.steps.length);
  if (!items.length && !j.money.length) return null;
  return (
    <div className={clsx('space-y-1.5', compact && 'text-sm')}>
      {items.map((i) => (
        <div key={i.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {i.thumbnail ? <img src={i.thumbnail} alt="" className="h-7 w-7 shrink-0 rounded-md object-cover" /> : <span className="h-7 w-7 shrink-0 rounded-md bg-slate-100" />}
          <span className="min-w-[9rem] max-w-[16rem] truncate text-[13px] font-medium text-ink" title={i.title}>{i.quantity} × {i.title}{i.variant_title && <span className="font-normal text-ink-mute"> · {i.variant_title}</span>}</span>
          {i.steps.map((s, k) => <Step key={k} s={s} />)}
        </div>
      ))}
      {j.money.length > 0 && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 pl-9 text-xs text-ink-mute">
          {j.money.map((m, k) => <span key={k} className={m.kind === 'due' ? 'text-amber-700' : undefined}>৳ {m.kind === 'refund' ? 'Refunded' : m.kind === 'due' ? 'To refund' : 'Taken off the bill'} <b className={m.kind === 'due' ? '' : 'text-ink-soft'}>{taka(m.amount)}</b>{m.note ? ` · ${m.note.toLowerCase()}` : ''}</span>)}
        </div>
      )}
    </div>
  );
}
