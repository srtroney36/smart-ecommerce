// Partners and their money: what each put in and took out. Not income and not an expense: it is the owners' stake.
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, Modal, Spinner, Stat, Table, Td, Toggle } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { day, taka } from '../../lib/format.ts';
import { EntryModal, blankEntry, type EntryForm } from './CashBook.tsx';
import { useRefreshBooks, type Ledger } from './shared.tsx';

type Partner = { id: string; name: string; phone: string | null; is_active: boolean; invested: number; drawn: number; net: number };

export function Partners() {
  const can = useCan();
  const refresh = useRefreshBooks();
  const q = useQuery({ queryKey: ['books', 'partners'], queryFn: () => api<{ partners: Partner[] }>('/admin/accounting/partners') });
  const history = useQuery({ queryKey: ['books', 'ledger', 'capital'], queryFn: () => api<Ledger>('/admin/accounting/ledger', { query: { category: 'capital_contribution,partner_drawing', limit: 100 } }) });
  const [f, setF] = useState<{ id?: string; name: string; phone: string; is_active: boolean } | null>(null);
  const [entry, setEntry] = useState<EntryForm | null>(null);
  const save = useMutation({ mutationFn: () => post(f!.id ? `/admin/accounting/partners/${f!.id}` : '/admin/accounting/partners', { ...f, phone: f!.phone || null }), onSuccess: () => { setF(null); refresh(); } });
  if (!q.data) return <Spinner />;
  const invested = q.data.partners.reduce((s, p) => s + p.invested, 0), drawn = q.data.partners.reduce((s, p) => s + p.drawn, 0);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat label="Partners put in" value={taka(invested)} /><Stat label="Partners took out" value={taka(drawn)} /><Stat label="Net capital" value={taka(invested - drawn)} />
      </div>
      <Card title="Partners" padded={false} actions={can('accounting:write') && <Button size="sm" onClick={() => setF({ name: '', phone: '', is_active: true })}>+ Partner</Button>}>
        {!q.data.partners.length ? <Empty title="No partners yet" /> : <Table head={['Name', 'Put in', 'Took out', 'Net capital', '']}>{q.data.partners.map((p) => (
          <tr key={p.id} className={p.is_active ? '' : 'opacity-50'}><Td>{p.name}{!p.is_active && <Badge className="ml-2">inactive</Badge>}</Td><Td className="tabular-nums">{taka(p.invested)}</Td><Td className="tabular-nums">{taka(p.drawn)}</Td><Td className="tabular-nums font-medium">{taka(p.net)}</Td>
            <Td className="whitespace-nowrap text-right">{can('accounting:write') && <>
              <Button size="sm" variant="primary" onClick={() => setEntry(blankEntry('capital_contribution', { partner_id: p.id }))}>Investment</Button>{' '}
              <Button size="sm" onClick={() => setEntry(blankEntry('partner_drawing', { partner_id: p.id }))}>Withdrawal</Button>{' '}
              <Button size="sm" variant="ghost" onClick={() => setF({ id: p.id, name: p.name, phone: p.phone ?? '', is_active: p.is_active })}>Edit</Button></>}</Td></tr>))}</Table>}
      </Card>
      <Card title="Investments and withdrawals" padded={false}>
        {!history.data?.entries.length ? <Empty title="Nothing recorded yet" /> : <Table head={['Date', 'Partner', 'What', 'Account', 'Amount']}>{history.data.entries.map((e) => (
          <tr key={e.id}><Td>{day(e.entry_date)}</Td><Td>{e.partner_name}</Td><Td>{e.category === 'capital_contribution' ? 'Investment' : 'Withdrawal'}{e.description && <span className="ml-2 text-xs text-ink-mute">{e.description}</span>}</Td><Td>{e.account_name}</Td>
            <Td className={`tabular-nums ${e.direction === 'in' ? 'text-emerald-700' : 'text-red-600'}`}>{e.direction === 'in' ? '+' : '−'}{taka(e.amount)}</Td></tr>))}</Table>}
        <p className="px-4 py-2 text-xs text-ink-mute">Edit or delete one in the Cash book. This money is the owners' stake: it raises or lowers the account but never counts as sales or as an expense.</p>
      </Card>
      {entry && <EntryModal form={entry} onClose={() => setEntry(null)} title={entry.category === 'capital_contribution' ? 'Partner investment' : 'Partner withdrawal'} categories={[entry.category]} />}
      <Modal open={!!f} onClose={() => setF(null)} title="Partner" footer={<Button variant="primary" loading={save.isPending} disabled={!f?.name.trim()} onClick={() => save.mutate()}>Save</Button>}>
        {f && <div className="space-y-3"><Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="Phone"><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Toggle checked={f.is_active} onChange={(v) => setF({ ...f, is_active: v })} label="Active" /><ErrorNote error={save.error} /></div>}
      </Modal>
    </div>
  );
}
