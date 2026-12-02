// Reports: sales and real profit over any range, where orders come from, best sellers, delivery success.
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { BarSeries } from '../components/charts.tsx';
import { Card, Input, PageHeader, Spinner, Stat, Table, Td } from '../components/ui.tsx';
import { Channel } from '../components/status.tsx';
import { api } from '../lib/api.ts';
import { num, taka, todayStr } from '../lib/format.ts';

type Report = {
  range: { from: string; to: string };
  totals: { orders: number; cancelled: number; delivered: number; returned: number; ai_orders: number; average_order_value: number; delivery_success_rate: number | null };
  by_day: { day: string; orders: number; revenue: number; profit: number }[];
  by_source: { source: string; orders: number; revenue: number }[];
  top_products: { title: string; thumbnail: string | null; units: number; sales: number }[];
  top_districts: { district: string; orders: number }[];
  profit: { revenue: number; cost_of_goods: number; courier_cost: number; gross_profit: number; gross_margin: number | null; net_profit: number; delivery_margin: number };
};

export function Insights() {
  const [range, setRange] = useState({ from: new Date(Date.now() - 29 * 86400_000 + 6 * 3600_000).toISOString().slice(0, 10), to: todayStr() });
  const q = useQuery({ queryKey: ['insights', range], queryFn: () => api<Report>('/admin/insights/sales', { query: range }) });
  return (
    <>
      <PageHeader title="Reports" subtitle="Real profit: after cost of goods, courier charges, returns and what the business spends." actions={<>
        <Input type="date" className="w-40" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} aria-label="From" />
        <Input type="date" className="w-40" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} aria-label="To" /></>} />
      {!q.data ? <Spinner /> : (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Revenue" value={taka(q.data.profit.revenue)} hint={`${num(q.data.totals.orders)} orders · avg ${taka(q.data.totals.average_order_value)}`} />
            <Stat label="Gross profit" value={taka(q.data.profit.gross_profit)} hint={q.data.profit.gross_margin !== null ? `${q.data.profit.gross_margin}% margin` : undefined} />
            <Stat label="Net profit" value={taka(q.data.profit.net_profit)} tone={q.data.profit.net_profit >= 0 ? 'good' : 'bad'} hint="after the cash book's expenses" />
            <Stat label="Delivery success" value={q.data.totals.delivery_success_rate === null ? '—' : `${q.data.totals.delivery_success_rate}%`} hint={`${q.data.totals.delivered} delivered · ${q.data.totals.returned} returned · ${q.data.totals.cancelled} cancelled`} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Revenue per day"><BarSeries data={q.data.by_day.map((d) => ({ label: d.day.slice(5), value: d.revenue, sub: `${d.orders} orders` }))} format={taka} /></Card>
            <Card title="Orders per day"><BarSeries data={q.data.by_day.map((d) => ({ label: d.day.slice(5), value: d.orders }))} format={(n) => `${n} orders`} /></Card>
          </div>
          <div className="grid gap-4 lg:grid-cols-3">
            <Card title="Where orders come from" padded={false}><Table head={['Channel', 'Orders', 'Revenue']}>{q.data.by_source.map((s) => <tr key={s.source}><Td><Channel c={s.source} /></Td><Td>{s.orders}</Td><Td>{taka(s.revenue)}</Td></tr>)}</Table>
              <p className="px-4 py-2 text-xs text-ink-mute">{q.data.totals.ai_orders} order(s) taken by the AI</p></Card>
            <Card title="Best sellers" padded={false}><Table head={['Product', 'Units', 'Sales']}>{q.data.top_products.map((p, i) => <tr key={i}><Td>{p.title}</Td><Td>{p.units}</Td><Td>{taka(p.sales)}</Td></tr>)}</Table></Card>
            <Card title="Top districts" padded={false}><Table head={['District', 'Orders']}>{q.data.top_districts.map((d) => <tr key={d.district}><Td>{d.district}</Td><Td>{d.orders}</Td></tr>)}</Table></Card>
          </div>
          <Card title="Delivery">
            <p className="text-sm">Customers paid {taka(q.data.profit.revenue ? q.data.profit.delivery_margin + q.data.profit.courier_cost : 0)} for delivery; couriers charged {taka(q.data.profit.courier_cost)}.
              Delivery {q.data.profit.delivery_margin >= 0 ? 'made' : 'lost'} <b className={q.data.profit.delivery_margin >= 0 ? 'text-emerald-700' : 'text-red-600'}>{taka(Math.abs(q.data.profit.delivery_margin))}</b>.</p>
          </Card>
        </div>
      )}
    </>
  );
}
