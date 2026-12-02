// Paying for stock. You pay an advance (or a deposit, e.g. for seasoning) when you place an order and the rest when the
// goods arrive. An advance is not an expense: it is money sitting with the supplier, counted in net worth, and used up
// when you restock from that supplier ("use the advance" in the Restock window).
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, Empty, Spinner, Stat, Table, Td } from '../../components/ui.tsx';
import { api, del } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { day, taka } from '../../lib/format.ts';
import { EntryModal, blankEntry, editEntry, type EntryForm } from './CashBook.tsx';
import { useRefreshBooks, type Ledger, type Range } from './shared.tsx';

type Adv = { suppliers: { id: string; name: string; advanced: number; applied: number; balance: number }[]; total: number };

export function StockPayments({ range }: { range: Range }) {
  const can = useCan();
  const refresh = useRefreshBooks();
  const adv = useQuery({ queryKey: ['books', 'advances'], queryFn: () => api<Adv>('/admin/accounting/supplier-advances') });
  const advances = useQuery({ queryKey: ['books', 'ledger', 'supplier_advance'], queryFn: () => api<Ledger>('/admin/accounting/ledger', { query: { category: 'supplier_advance', limit: 100 } }) });
  const bought = useQuery({ queryKey: ['books', 'ledger', 'inventory_purchase', range], queryFn: () => api<Ledger>('/admin/accounting/ledger', { query: { ...range, category: 'inventory_purchase', limit: 200 } }) });
  const [form, setForm] = useState<EntryForm | null>(null);
  const remove = useMutation({ mutationFn: (id: string) => del(`/admin/accounting/ledger/${id}`), onSuccess: refresh });
  if (!adv.data) return <Spinner />;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Advances with suppliers" value={taka(adv.data.total)} hint="Paid ahead, not yet used on a restock" />
        <Stat label="Paid for stock in these dates" value={taka(bought.data?.cash_out ?? 0)} hint="Cash paid when goods arrived" />
        <Stat label="Advances paid in these dates" value={taka(advances.data?.entries.filter((e) => e.entry_date >= range.from && e.entry_date <= range.to).reduce((s, e) => s + e.amount, 0) ?? 0)} />
      </div>
      <Card title="What each supplier holds of yours" padded={false} actions={can('accounting:write') && <Button size="sm" variant="primary" onClick={() => setForm(blankEntry('supplier_advance'))}>+ Advance / deposit</Button>}>
        {!adv.data.suppliers.length ? <Empty title="No advances yet">When you pay a supplier ahead of delivery, record it here so it is not counted as a cost.</Empty> : <Table head={['Supplier', 'Paid ahead', 'Used on restocks', 'Still with them']}>
          {adv.data.suppliers.map((s) => <tr key={s.id}><Td>{s.name}</Td><Td className="tabular-nums">{taka(s.advanced)}</Td><Td className="tabular-nums">{taka(s.applied)}</Td><Td className="tabular-nums font-medium">{taka(s.balance)}</Td></tr>)}</Table>}
        <p className="px-4 py-2 text-xs text-ink-mute">When the goods arrive, restock them from the Stock page, choose the supplier and tick the advance to use: only the rest is paid from your account.</p>
      </Card>
      <Card title="Advances and deposits paid" padded={false}>
        {!advances.data?.entries.length ? <Empty title="None recorded" /> : <Table head={['Date', 'Supplier', 'What for', 'Paid from', 'Amount', '']}>
          {advances.data.entries.map((e) => (
            <tr key={e.id}><Td>{day(e.entry_date)}</Td><Td>{e.supplier_name}</Td><Td>{e.description}</Td><Td>{e.account_name ?? 'before the books started'}</Td><Td className="tabular-nums">{taka(e.amount)}</Td>
              <Td className="whitespace-nowrap text-right">{can('accounting:write') && <button className="mr-3 text-xs text-brand" onClick={() => setForm(editEntry(e))}>Edit</button>}
                {can('accounting:delete') && <button className="text-xs text-red-600" onClick={() => confirm('Delete this advance?') && remove.mutate(e.id)}>Delete</button>}</Td></tr>))}</Table>}
      </Card>
      <Card title="Stock paid for on arrival" padded={false}>
        {!bought.data?.entries.length ? <Empty title="No restocks paid in these dates" /> : <Table head={['Date', 'What', 'Paid from', 'Amount']}>
          {bought.data.entries.map((e) => <tr key={e.id}><Td>{day(e.entry_date)}</Td><Td>{e.description}</Td><Td>{e.account_name}</Td><Td className="tabular-nums">{taka(e.amount)}</Td></tr>)}</Table>}
      </Card>
      {form && <EntryModal form={form} onClose={() => setForm(null)} title={form.id ? 'Edit advance' : 'Advance or deposit to a supplier'} categories={['supplier_advance']} />}
    </div>
  );
}
