// Issues → Cases: every order whose products went back, went out again or are on the way, one card each, its
// products' journeys in it. Open cases first. A card opens its order; Received… and Return or exchange… act on it.
import { useNavigate } from 'react-router-dom';
import { Button, clsx } from '../../components/ui.tsx';
import { dateTime } from '../../lib/format.ts';
import { JourneyView, type Journey } from './Journey.tsx';
import type { OrderCard } from './shared.tsx';

export function CaseList({ orders, onReceive, onReturn, canWrite }: {
  orders: (OrderCard & { journey?: Journey })[]; onReceive: (o: OrderCard) => void; onReturn: (o: OrderCard) => void; canWrite: boolean;
}) {
  const nav = useNavigate();
  return (
    <div className="space-y-2.5 px-4 py-4 md:px-8">
      {orders.map((o) => {
        const j = o.journey;
        const coming = o.parcels.some((p) => p.status === 'returning') || (o.open_returns ?? []).length > 0;
        const delivered = o.parcels.some((p) => p.status === 'delivered') && o.status !== 'cancelled';
        return (
          <section key={o.id} role="link" tabIndex={0} onClick={() => nav(`/orders/${o.id}`)} onKeyDown={(e) => e.key === 'Enter' && nav(`/orders/${o.id}`)}
            className={clsx('cursor-pointer rounded-xl border bg-white shadow-sm transition hover:border-slate-300', j?.open ? 'border-sky-200 shadow-[inset_3px_0_0_#0ea5e9]' : 'border-line')}>
            <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-2">
              <b className="text-[15px]">#{o.display_id}</b>
              <span className="text-sm font-medium">{o.customer_name}</span>
              <span className="text-xs tabular-nums text-ink-mute">{o.customer_phone}</span>
              <span className={clsx('rounded-full px-2 py-0.5 text-[11px] font-semibold', j?.open ? 'bg-sky-50 text-sky-700' : 'bg-slate-100 text-ink-mute')}>{j?.open ? 'Open' : 'Done'}</span>
              {o.issue_at && <span className="text-xs text-ink-mute">{dateTime(o.issue_at)}</span>}
              {canWrite && <span className="ml-auto flex gap-1.5" onClick={(e) => e.stopPropagation()}>
                {coming && <Button size="sm" variant="primary" onClick={() => onReceive(o)}>↩ Received…</Button>}
                {delivered && <Button size="sm" onClick={() => onReturn(o)}>Return or exchange…</Button>}
              </span>}
            </header>
            <div className="px-3 py-2.5">{j ? <JourneyView j={j} /> : null}</div>
          </section>
        );
      })}
    </div>
  );
}
