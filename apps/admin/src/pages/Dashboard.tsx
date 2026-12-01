// Home: what needs a person right now, today's numbers, and the last 30 days.
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { BarSeries } from '../components/charts.tsx';
import { Card, PageHeader, Spinner, Stat } from '../components/ui.tsx';
import { api } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { num, taka, waited } from '../lib/format.ts';

type Dash = {
  today: { orders: number; sales: number; ai_orders: number; website: number };
  processing: { stages: Record<string, { count: number; oldest_waiting_minutes: number | null }>; flags_open: number; follow_ups_due: number; ai_drafts: number; unallocated: number };
  inbox: { open: number; needs_human: number; unread: number; drafts: number };
  low_stock: number;
  last_30_days: { by_day: { day: string; orders: number; revenue: number; profit: number }[]; totals: { orders: number; delivery_success_rate: number | null; average_order_value: number }; profit: { revenue: number; gross_profit: number; net_profit: number } } | null;
};

export function Dashboard() {
  const me = useMe();
  const d = useQuery({ queryKey: ['dashboard'], queryFn: () => api<Dash>('/admin/dashboard'), refetchInterval: 60_000 });
  if (!d.data) return <Spinner />;
  const { today, processing: p, inbox, last_30_days: m } = d.data;
  const todo = [
    { n: p.stages.to_confirm?.count, label: 'orders to confirm', to: '/orders?stage=to_confirm&range=all', wait: p.stages.to_confirm?.oldest_waiting_minutes },
    { n: p.unallocated, label: 'orders waiting for stock (unallocated)', to: '/orders?stage=to_confirm&range=all' },
    { n: p.stages.to_pack?.count, label: 'to pack', to: '/orders?stage=to_pack&range=all', wait: p.stages.to_pack?.oldest_waiting_minutes },
    { n: p.stages.to_ship?.count, label: 'packed, no courier booked', to: '/orders?stage=to_ship&range=all', wait: p.stages.to_ship?.oldest_waiting_minutes },
    { n: p.stages.courier_booked?.count, label: 'booked, waiting for pickup', to: '/orders?stage=courier_booked&range=all', wait: p.stages.courier_booked?.oldest_waiting_minutes },
    { n: p.stages.returning?.count, label: 'parcels coming back', to: '/orders?stage=returning&range=all' },
    { n: p.ai_drafts, label: 'orders the AI drafted', to: '/orders?status=draft&range=all' },
    { n: p.follow_ups_due, label: 'follow-ups due', to: '/orders?flagged=true&range=all' },
    { n: inbox.needs_human, label: 'chats need you', to: '/inbox' },
    { n: inbox.drafts, label: 'AI replies waiting for approval', to: '/inbox' },
    { n: d.data.low_stock, label: 'products low on stock', to: '/inventory?low=true' },
  ].filter((x) => x.n);
  return (
    <>
      <PageHeader title={`Hello, ${me.user.name.split(' ')[0]}`} subtitle="Here is what is happening in your shop." />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Needs you now" className="lg:col-span-1">
          {todo.length ? (
            <ul className="divide-y divide-line">
              {todo.map((t) => (
                <li key={t.label}>
                  <Link to={t.to} className="flex items-center justify-between py-2 text-sm hover:text-brand">
                    <span><b className="tabular-nums">{t.n}</b> {t.label}</span>
                    {t.wait ? <span className="text-xs text-ink-mute">oldest {waited(t.wait)}</span> : <span className="text-ink-faint">›</span>}
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p className="py-6 text-center text-sm text-ink-mute">All caught up ✓</p>}
        </Card>
        <div className="grid gap-4 sm:grid-cols-2 lg:col-span-2">
          <Stat label="Orders today" value={num(today.orders)} hint={`${today.website} website · ${today.ai_orders} by the AI`} />
          <Stat label="Sales today" value={taka(today.sales)} />
          <Stat label="Open chats" value={num(inbox.open)} hint={`${inbox.unread} unread`} />
          <Stat label="In transit" value={num(p.stages.in_transit?.count ?? 0)} hint={`${p.stages.to_collect?.count ?? 0} delivered, money to collect`} />
        </div>
      </div>
      {m && (
        <div className="mt-4 grid gap-4 lg:grid-cols-3">
          <Card title="Revenue per day, last 30 days" className="lg:col-span-2">
            <BarSeries data={m.by_day.map((x) => ({ label: x.day.slice(5), value: x.revenue, sub: `${x.orders} orders` }))} format={taka} />
          </Card>
          <div className="grid gap-4">
            <Stat label="Revenue (30 days)" value={taka(m.profit.revenue)} hint={`${num(m.totals.orders)} orders · avg ${taka(m.totals.average_order_value)}`} />
            <Stat label="Net profit (30 days)" value={taka(m.profit.net_profit)} tone={m.profit.net_profit >= 0 ? 'good' : 'bad'} hint={`gross ${taka(m.profit.gross_profit)}`} />
            <Stat label="Delivery success" value={m.totals.delivery_success_rate === null ? '—' : `${m.totals.delivery_success_rate}%`} hint="delivered ÷ (delivered + returned)" />
          </div>
        </div>
      )}
    </>
  );
}
