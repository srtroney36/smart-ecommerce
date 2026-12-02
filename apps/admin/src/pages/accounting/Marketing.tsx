// Ad spend by platform and campaign. Each spend is paid from an account and counts as an expense.
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, Empty, ErrorNote, Field, Input, Modal, Select, Spinner, Stat, Table, Td } from '../../components/ui.tsx';
import { api, del, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { day, taka, todayStr } from '../../lib/format.ts';
import { AccountSelect, accountParam, useRefreshBooks, type Range } from './shared.tsx';

type Spend = { id: string; spend_date: string; platform: string; campaign: string | null; amount: number; messages: number | null; notes: string | null };
const PLATFORMS = ['facebook', 'instagram', 'google', 'tiktok', 'youtube', 'influencer', 'print', 'other'];

export function Marketing({ range }: { range: Range }) {
  const can = useCan();
  const refresh = useRefreshBooks();
  const q = useQuery({ queryKey: ['books', 'marketing', range], queryFn: () => api<{ spend: Spend[]; by_platform: { platform: string; amount: number; messages: number | null }[]; total: number }>('/admin/accounting/marketing', { query: range }) });
  const [f, setF] = useState<(Partial<Spend> & { account: string }) | null>(null);
  const save = useMutation({
    mutationFn: () => post(f!.id ? `/admin/accounting/marketing/${f!.id}` : '/admin/accounting/marketing', { spend_date: String(f!.spend_date).slice(0, 10), platform: f!.platform, campaign: f!.campaign || null,
      amount: Number(f!.amount), messages: f!.messages ? Number(f!.messages) : null, notes: f!.notes || null, account_id: accountParam(f!.account) ?? null }),
    onSuccess: () => { setF(null); refresh(); },
  });
  const remove = useMutation({ mutationFn: (id: string) => del(`/admin/accounting/marketing/${id}`), onSuccess: refresh });
  if (!q.data) return <Spinner />;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-4">
        <Stat label="Ad spend in these dates" value={taka(q.data.total)} />
        {q.data.by_platform.map((p) => <Stat key={p.platform} label={p.platform} value={taka(p.amount)} hint={p.messages ? `${p.messages} messages · ${taka(Math.round(Number(p.amount) / p.messages))} each` : undefined} />)}
      </div>
      <Card title="Ad spend" padded={false} actions={can('accounting:write') && <Button size="sm" variant="primary" onClick={() => setF({ spend_date: todayStr(), platform: 'facebook', campaign: '', amount: undefined, messages: null, account: '' })}>+ Spend</Button>}>
        {!q.data.spend.length ? <Empty title="No spend in these dates" /> : <Table head={['Date', 'Where', 'Campaign', 'Amount', 'Messages', '']}>{q.data.spend.map((s) => (
          <tr key={s.id}><Td>{day(s.spend_date)}</Td><Td>{s.platform}</Td><Td>{s.campaign}</Td><Td className="tabular-nums">{taka(s.amount)}</Td><Td>{s.messages ?? '—'}</Td>
            <Td className="whitespace-nowrap text-right">{can('accounting:write') && <button className="mr-3 text-xs text-brand" onClick={() => setF({ ...s, account: '' })}>Edit</button>}
              {can('accounting:delete') && <button className="text-xs text-red-600" onClick={() => confirm('Delete this spend?') && remove.mutate(s.id)}>Delete</button>}</Td></tr>))}</Table>}
      </Card>
      <Modal open={!!f} onClose={() => setF(null)} title="Ad spend" footer={<Button variant="primary" loading={save.isPending} disabled={!Number(f?.amount)} onClick={() => save.mutate()}>Save</Button>}>
        {f && <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Date"><Input type="date" value={String(f.spend_date).slice(0, 10)} onChange={(e) => setF({ ...f, spend_date: e.target.value })} /></Field>
          <Field label="Where"><Select value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}>{PLATFORMS.map((p) => <option key={p}>{p}</option>)}</Select></Field>
          <Field label="Campaign"><Input value={f.campaign ?? ''} onChange={(e) => setF({ ...f, campaign: e.target.value })} /></Field>
          <Field label="Amount (৳)"><Input type="number" value={f.amount ?? ''} onChange={(e) => setF({ ...f, amount: e.target.value as unknown as number })} /></Field>
          <Field label="Paid from" className="sm:col-span-2" hint={f.id ? 'Leave as is to keep the account it was paid from' : undefined}><AccountSelect value={f.account} onChange={(v) => setF({ ...f, account: v })} /></Field>
          <Field label="Messages it brought" hint="From the ads manager, optional"><Input type="number" value={f.messages ?? ''} onChange={(e) => setF({ ...f, messages: e.target.value as unknown as number })} /></Field>
          <div className="sm:col-span-2"><ErrorNote error={save.error} /></div></div>}
      </Modal>
    </div>
  );
}
