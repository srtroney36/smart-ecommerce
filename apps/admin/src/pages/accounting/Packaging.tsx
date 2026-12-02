// Packaging: boxes, tape, wrap. Expensed the day it is bought; there is no stock of packaging to carry.
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, Empty, Spinner, Stat, Table, Td } from '../../components/ui.tsx';
import { api, del } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { day, taka } from '../../lib/format.ts';
import { EntryModal, blankEntry, editEntry, type EntryForm } from './CashBook.tsx';
import { useRefreshBooks, type Ledger, type Range } from './shared.tsx';

export function Packaging({ range }: { range: Range }) {
  const can = useCan();
  const refresh = useRefreshBooks();
  const q = useQuery({ queryKey: ['books', 'ledger', 'packaging', range], queryFn: () => api<Ledger>('/admin/accounting/ledger', { query: { ...range, category: 'packaging', limit: 300 } }) });
  const parcels = useQuery({ queryKey: ['books', 'dashboard', range], queryFn: () => api<{ period: { profit: { orders: number } } }>('/admin/accounting/dashboard', { query: range }) });
  const [form, setForm] = useState<EntryForm | null>(null);
  const remove = useMutation({ mutationFn: (id: string) => del(`/admin/accounting/ledger/${id}`), onSuccess: refresh });
  if (!q.data) return <Spinner />;
  const orders = parcels.data?.period.profit.orders ?? 0;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Packaging bought in these dates" value={taka(q.data.cash_out)} />
        <Stat label="Purchases" value={q.data.count} />
        <Stat label="Per order" value={orders ? taka(Math.round(q.data.cash_out / orders)) : '—'} hint={`${orders} orders in these dates`} />
      </div>
      <Card title="Packaging purchases" padded={false} actions={can('accounting:write') && <Button size="sm" variant="primary" onClick={() => setForm(blankEntry('packaging'))}>+ Purchase</Button>}>
        {!q.data.entries.length ? <Empty title="No packaging bought in these dates" /> : <Table head={['Date', 'What', 'Paid from', 'Amount', '']}>{q.data.entries.map((e) => (
          <tr key={e.id}><Td>{day(e.entry_date)}</Td><Td>{e.description}</Td><Td>{e.account_name}</Td><Td className="tabular-nums">{taka(e.amount)}</Td>
            <Td className="whitespace-nowrap text-right">{can('accounting:write') && <button className="mr-3 text-xs text-brand" onClick={() => setForm(editEntry(e))}>Edit</button>}
              {can('accounting:delete') && <button className="text-xs text-red-600" onClick={() => confirm('Delete this purchase?') && remove.mutate(e.id)}>Delete</button>}</Td></tr>))}</Table>}
        <p className="px-4 py-2 text-xs text-ink-mute">Profit counts what you actually spent on packaging, once. The "packaging cost per parcel" in Settings is only an estimate inside each order's own profit.</p>
      </Card>
      {form && <EntryModal form={form} onClose={() => setForm(null)} title={form.id ? 'Edit purchase' : 'Packaging purchase'} categories={['packaging']} />}
    </div>
  );
}
