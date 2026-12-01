import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Card, Empty, Input, PageHeader, Select, Spinner } from '../../components/ui.tsx';
import { api } from '../../lib/api.ts';
import { OrderCardRow, type OrderCard } from './shared.tsx';

export function OrderList() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const set = (k: string, v: string) => { const n = new URLSearchParams(params); if (v) n.set(k, v); else n.delete(k); n.delete('offset'); setParams(n); };
  const query = Object.fromEntries(params);
  const offset = Number(params.get('offset') ?? 0);
  const list = useQuery({ queryKey: ['orders', 'list', query], queryFn: () => api<{ orders: OrderCard[]; count: number }>('/admin/orders', { query: { ...query, limit: 50 } }) });
  return (
    <>
      <PageHeader title="All orders" back={<Link to="/orders" className="text-sm text-brand">‹ Processing</Link>} actions={<Link to="/orders/new"><Button variant="primary">+ New order</Button></Link>} />
      <div className="mb-3 flex flex-wrap gap-2">
        <form onSubmit={(e) => { e.preventDefault(); set('q', q); }} className="flex-1 min-w-[220px]"><Input placeholder="Search #number, name, phone, tracking…" value={q} onChange={(e) => setQ(e.target.value)} /></form>
        <Select className="w-40" value={params.get('status') ?? ''} onChange={(e) => set('status', e.target.value)}>
          <option value="">Any status</option>{['draft', 'pending', 'confirmed', 'completed', 'cancelled'].map((s) => <option key={s} value={s}>{s}</option>)}
        </Select>
        <Select className="w-40" value={params.get('source') ?? ''} onChange={(e) => set('source', e.target.value)}>
          <option value="">Any source</option>{['website', 'webchat', 'messenger', 'instagram', 'whatsapp', 'facebook', 'phone', 'walk_in', 'other'].map((s) => <option key={s} value={s}>{s}</option>)}
        </Select>
        <Select className="w-44" value={params.get('payment_status') ?? ''} onChange={(e) => set('payment_status', e.target.value)}>
          <option value="">Any payment</option>{['awaiting', 'not_paid', 'partially_paid', 'paid', 'refunded', 'refund_due'].map((s) => <option key={s} value={s}>{s}</option>)}
        </Select>
        <Input type="date" className="w-40" value={params.get('from') ?? ''} onChange={(e) => set('from', e.target.value)} aria-label="From" />
        <Input type="date" className="w-40" value={params.get('to') ?? ''} onChange={(e) => set('to', e.target.value)} aria-label="To" />
        <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" className="accent-brand" checked={params.get('flagged') === 'true'} onChange={(e) => set('flagged', e.target.checked ? 'true' : '')} />Flagged</label>
      </div>
      <Card padded={false}>
        {list.isLoading ? <Spinner /> : !list.data?.orders.length ? <Empty title="No orders match" /> : (
          <>
            <div className="divide-y divide-line">{list.data.orders.map((o) => <OrderCardRow key={o.id} o={o} />)}</div>
            <div className="flex items-center justify-between border-t border-line px-4 py-2 text-sm text-ink-mute">
              <span>{offset + 1}–{offset + list.data.orders.length} of {list.data.count}</span>
              <span className="flex gap-2">
                <Button size="sm" disabled={!offset} onClick={() => set('offset', String(Math.max(0, offset - 50)))}>Previous</Button>
                <Button size="sm" disabled={offset + 50 >= list.data.count} onClick={() => { const n = new URLSearchParams(params); n.set('offset', String(offset + 50)); setParams(n); }}>Next</Button>
              </span>
            </div>
          </>
        )}
      </Card>
    </>
  );
}
