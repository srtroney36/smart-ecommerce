// Setup: when the books start and what everything held that day, plus the accounts themselves. You can begin at any
// point in the life of the business: opening figures can be approximate and corrected later; the Overview's books
// check and "Count your money" show how close they are.
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Badge, Button, Card, ErrorNote, Field, Input, Modal, Select, Spinner, Table, Td, Toggle } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { taka, todayStr } from '../../lib/format.ts';
import { useAccounts, useRefreshBooks } from './shared.tsx';

type Setup = { start_date: string | null; accounts: { id: string; name: string; kind: string; is_active: boolean; opening: number }[]; couriers: { courier: string; label: string; opening: number }[]; opening_stock: number; opening_assets: number };

export function Setup() {
  const refresh = useRefreshBooks();
  const q = useQuery({ queryKey: ['books', 'setup'], queryFn: () => api<Setup>('/admin/accounting/setup') });
  const [start, setStart] = useState('');
  const [acc, setAcc] = useState<Record<string, string>>({});
  const [cou, setCou] = useState<Record<string, string>>({});
  const [acct, setAcct] = useState<{ id?: string; name: string; kind: string; is_active: boolean; is_default: boolean } | null>(null);
  const accounts = useAccounts();
  useEffect(() => {
    if (!q.data) return;
    setStart(q.data.start_date ?? todayStr());
    setAcc(Object.fromEntries(q.data.accounts.map((a) => [a.id, a.opening ? String(a.opening) : ''])));
    setCou(Object.fromEntries(q.data.couriers.map((c) => [c.courier, c.opening ? String(c.opening) : ''])));
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => post('/admin/accounting/setup', { start_date: start, accounts: Object.entries(acc).map(([account_id, v]) => ({ account_id, amount: Number(v) || 0 })),
      couriers: Object.entries(cou).map(([courier, v]) => ({ courier, amount: Number(v) || 0 })) }),
    onSuccess: refresh,
  });
  const saveAcct = useMutation({ mutationFn: () => post(acct!.id ? `/admin/accounting/accounts/${acct!.id}` : '/admin/accounting/accounts', acct), onSuccess: () => { setAcct(null); refresh(); } });
  if (!q.data) return <Spinner />;
  const total = Object.values(acc).reduce((s, v) => s + (Number(v) || 0), 0) + Object.values(cou).reduce((s, v) => s + (Number(v) || 0), 0) + q.data.opening_stock + q.data.opening_assets;
  return (
    <div className="space-y-4">
      <Card title="When do the books start?">
        <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
          <Field label="Start date" hint="Reports, courier balances and the books check count from this day. Pick today to start fresh, or an earlier day if you want older parcels counted."><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <p className="self-end text-sm text-ink-soft">Then enter what you held that day. Rough figures are fine; use Count on the Overview to correct an account any time.</p>
        </div>
      </Card>
      <Card title="What each account held on the start date" padded={false}>
        <Table head={['Account', 'Opening balance (৳)', '']}>
          {q.data.accounts.map((a) => <tr key={a.id}><Td>{a.name}{!a.is_active && <Badge className="ml-2">not in use</Badge>}</Td><Td><Input type="number" min={0} className="w-48" value={acc[a.id] ?? ''} onChange={(e) => setAcc({ ...acc, [a.id]: e.target.value })} /></Td>
            <Td className="text-right"><Button size="sm" variant="ghost" onClick={() => { const x = accounts.data?.accounts.find((y) => y.id === a.id); if (x) setAcct({ id: x.id, name: x.name, kind: x.kind, is_active: x.is_active, is_default: x.is_default }); }}>Edit account</Button></Td></tr>)}
        </Table>
        <div className="border-t border-line px-4 py-3"><Button size="sm" onClick={() => setAcct({ name: '', kind: 'cash', is_active: true, is_default: false })}>+ Account</Button></div>
      </Card>
      <Card title="Money held by couriers on the start date" padded={false}>
        <Table head={['Courier', 'What they held for you (৳)']}>
          {q.data.couriers.map((c) => <tr key={c.courier}><Td>{c.label}</Td><Td><Input type="number" className="w-48" value={cou[c.courier] ?? ''} onChange={(e) => setCou({ ...cou, [c.courier]: e.target.value })} /></Td></tr>)}
        </Table>
        <p className="px-4 py-2 text-xs text-ink-mute">The balance each courier's app showed on the start date. Parcels delivered after it are added automatically.</p>
      </Card>
      <Card title="Stock and equipment you already had">
        <ul className="space-y-1 text-sm">
          <li>Stock: <b>{taka(q.data.opening_stock)}</b> <span className="text-ink-mute">at cost. Add it in Products (opening stock) or Stock; it counts here automatically.</span></li>
          <li>Equipment: <b>{taka(q.data.opening_assets)}</b> <span className="text-ink-mute">add in Assets and tick "Owned from the start".</span></li>
          <li className="text-ink-mute">Advances you paid a supplier before the start date: add in Stock payments and choose "Paid before the books started".</li>
        </ul>
      </Card>
      <div className="flex items-center gap-4">
        <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Save start and opening balances</Button>
        <span className="text-sm text-ink-soft">The business started with <b>{taka(total)}</b> in all.</span>
        {save.isSuccess && <span className="text-sm text-emerald-700">Saved.</span>}
      </div>
      <ErrorNote error={save.error} />
      <Modal open={!!acct} onClose={() => setAcct(null)} title={acct?.id ? 'Edit account' : 'New account'} footer={<Button variant="primary" loading={saveAcct.isPending} disabled={!acct?.name.trim()} onClick={() => saveAcct.mutate()}>Save</Button>}>
        {acct && <div className="space-y-3">
          <Field label="Name"><Input value={acct.name} onChange={(e) => setAcct({ ...acct, name: e.target.value })} placeholder="Nagad, a second bank…" autoFocus /></Field>
          <Field label="Kind"><Select value={acct.kind} onChange={(e) => setAcct({ ...acct, kind: e.target.value })}><option value="cash">Cash</option><option value="bank">Bank</option><option value="mobile">Mobile wallet</option></Select></Field>
          <Toggle checked={acct.is_default} onChange={(v) => setAcct({ ...acct, is_default: v })} label="Default account" hint="Used when an entry does not say which account" />
          <Toggle checked={acct.is_active} onChange={(v) => setAcct({ ...acct, is_active: v })} label="In use" hint="Switch off an account you have closed. Its history stays." />
          <ErrorNote error={saveAcct.error} /></div>}
      </Modal>
    </div>
  );
}
