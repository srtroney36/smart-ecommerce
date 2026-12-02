// The cash book: every taka in and out, by date, with the balance after each line. Filter by account or kind.
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, Modal, Select, Spinner, Table, Td } from '../../components/ui.tsx';
import { api, del, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { day, taka, todayStr } from '../../lib/format.ts';
import { TransferModal } from './Overview.tsx';
import { AccountSelect, accountParam, useCategories, useRefreshBooks, type Entry, type Ledger, type Range } from './shared.tsx';

export type EntryForm = { id?: string; entry_date: string; category: string; amount: string; description: string; reference: string; partner_id: string; supplier_id: string; employee_id: string; period: string; account: string };
export const blankEntry = (category: string, extra: Partial<EntryForm> = {}): EntryForm => ({ entry_date: todayStr(), category, amount: '', description: '', reference: '', partner_id: '', supplier_id: '', employee_id: '', period: '', account: '', ...extra });
export const editEntry = (e: Entry): EntryForm => ({ id: e.id, entry_date: e.entry_date, category: e.category, amount: String(e.amount), description: e.description ?? '', reference: e.reference ?? '', partner_id: e.partner_id ?? '',
  supplier_id: e.supplier_id ?? '', employee_id: e.employee_id ?? '', period: e.period ?? '', account: e.account_id ?? '__none' });

// One form for every hand-written entry. `categories` limits what can be picked (the Packaging tab offers only packaging).
export function EntryModal({ form, onClose, title, categories }: { form: EntryForm; onClose: () => void; title: string; categories?: string[] }) {
  const refresh = useRefreshBooks();
  const cats = useCategories();
  const partners = useQuery({ queryKey: ['books', 'partners'], queryFn: () => api<{ partners: { id: string; name: string }[] }>('/admin/accounting/partners') });
  const suppliers = useQuery({ queryKey: ['suppliers'], queryFn: () => api<{ suppliers: { id: string; name: string }[] }>('/admin/suppliers') });
  const [f, setF] = useState(form);
  const options = cats.data?.categories.filter((c) => c.manual && (!categories || categories.includes(c.key))) ?? [];
  const cat = cats.data?.categories.find((c) => c.key === f.category);
  const save = useMutation({
    mutationFn: () => post(f.id ? `/admin/accounting/ledger/${f.id}` : '/admin/accounting/ledger', {
      entry_date: f.entry_date, category: f.category, amount: Number(f.amount), description: f.description || null, reference: f.reference || null,
      partner_id: cat?.needs_partner ? f.partner_id || null : null, supplier_id: cat?.needs_supplier ? f.supplier_id || null : null,
      employee_id: f.category === 'salary' ? f.employee_id || null : null, period: f.category === 'salary' ? f.period || null : null, account_id: accountParam(f.account) }),
    onSuccess: () => { refresh(); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={title} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={save.isPending} disabled={!Number(f.amount)} onClick={() => save.mutate()}>Save</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Date"><Input type="date" value={f.entry_date} onChange={(e) => setF({ ...f, entry_date: e.target.value })} /></Field>
        <Field label="Amount"><Input type="number" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} autoFocus /></Field>
        {options.length > 1 && <Field label="Kind" className="sm:col-span-2" hint={cat?.help}><Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
          {options.map((c) => <option key={c.key} value={c.key}>{c.label} ({c.direction === 'in' ? 'money in' : 'money out'})</option>)}</Select></Field>}
        <Field label={cat?.direction === 'in' ? 'Into which account' : 'Paid from which account'} className="sm:col-span-2"><AccountSelect value={f.account} onChange={(v) => setF({ ...f, account: v })} allowNone={cat?.account_optional} /></Field>
        {cat?.needs_partner && <Field label="Partner" className="sm:col-span-2"><Select value={f.partner_id} onChange={(e) => setF({ ...f, partner_id: e.target.value })}><option value="">Choose…</option>{partners.data?.partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>}
        {cat?.needs_supplier && <Field label="Supplier" className="sm:col-span-2"><Select value={f.supplier_id} onChange={(e) => setF({ ...f, supplier_id: e.target.value })}><option value="">Choose…</option>{suppliers.data?.suppliers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>}
        <Field label="What for" className="sm:col-span-2"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <Field label="Reference (receipt or transaction no.)" className="sm:col-span-2"><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        <div className="sm:col-span-2"><ErrorNote error={save.error} /></div>
      </div>
    </Modal>
  );
}

// Rows entered by hand can be edited; rows written by a register (restock, asset, ad spend, courier payout) are changed there.
export const canEdit = (e: Entry, manualKeys: string[]) => e.source_type === 'manual' && manualKeys.includes(e.category);

export function CashBook({ range }: { range: Range }) {
  const can = useCan();
  const refresh = useRefreshBooks();
  const cats = useCategories();
  const [account, setAccount] = useState('');
  const [category, setCategory] = useState('');
  const [form, setForm] = useState<EntryForm | null>(null);
  const [transfer, setTransfer] = useState(false);
  const q = useQuery({ queryKey: ['books', 'ledger', range, account, category], queryFn: () => api<Ledger>('/admin/accounting/ledger', { query: { ...range, account_id: account, category, limit: 400 } }) });
  const remove = useMutation({ mutationFn: (id: string) => del(`/admin/accounting/ledger/${id}`), onSuccess: refresh });
  const manualKeys = cats.data?.categories.filter((c) => c.manual).map((c) => c.key) ?? [];
  const label = (k: string) => cats.data?.categories.find((c) => c.key === k)?.label ?? k;
  return (
    <Card title="Cash book" padded={false} actions={<div className="flex flex-wrap items-center gap-2">
      <div className="w-44"><AccountSelect value={account} onChange={setAccount} includeAll="All accounts" /></div>
      <Select className="w-48" value={category} onChange={(e) => setCategory(e.target.value)}><option value="">Everything</option>{cats.data?.categories.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</Select>
      {can('accounting:write') && <><Button size="sm" onClick={() => setTransfer(true)}>Move money</Button><Button size="sm" variant="primary" onClick={() => setForm(blankEntry('other_expense'))}>+ Entry</Button></>}
    </div>}>
      {!q.data ? <Spinner /> : <>
        <div className="flex flex-wrap gap-x-6 gap-y-1 border-b border-line px-4 py-2 text-sm">
          <span>Money in: <b className="text-emerald-700">{taka(q.data.cash_in)}</b></span><span>Money out: <b className="text-red-600">{taka(q.data.cash_out)}</b></span>
          {q.data.opening_balance !== null && <span className="text-ink-mute">Balance {range.from}: <b>{taka(q.data.opening_balance)}</b> → {range.to}: <b>{taka(q.data.closing_balance)}</b></span>}
        </div>
        {!q.data.entries.length ? <Empty title="No entries in these dates" /> : <Table head={['Date', 'What', 'Account', 'In', 'Out', 'Balance', '']}>{q.data.entries.map((e) => (
          <tr key={e.id}>
            <Td className="whitespace-nowrap">{day(e.entry_date)}</Td>
            <Td>{label(e.category)}{e.source_type !== 'manual' && <Badge className="ml-1">auto</Badge>}
              <div className="text-xs text-ink-mute">{[e.description, e.partner_name, e.employee_name, e.supplier_name].filter(Boolean).join(' · ')}</div></Td>
            <Td>{e.account_name ?? <span className="text-xs text-ink-mute">before start</span>}</Td>
            <Td className="tabular-nums text-emerald-700">{e.direction === 'in' ? taka(e.amount) : ''}</Td>
            <Td className="tabular-nums text-red-600">{e.direction === 'out' ? taka(e.amount) : ''}</Td>
            <Td className="tabular-nums text-ink-soft">{e.running != null ? taka(e.running) : ''}</Td>
            <Td className="whitespace-nowrap text-right">
              {can('accounting:write') && canEdit(e, manualKeys) && <button className="mr-3 text-xs text-brand" onClick={() => setForm(editEntry(e))}>Edit</button>}
              {e.source_type === 'manual' && can('accounting:delete') && <button className="text-xs text-red-600" onClick={() => confirm(e.transfer_group ? 'Delete this transfer (both sides)?' : 'Delete this entry?') && remove.mutate(e.id)}>Delete</button>}
            </Td></tr>))}</Table>}
        <p className="px-4 py-2 text-xs text-ink-mute">Sales are counted from your orders, so they are not typed here: record the money when it reaches an account (a courier payout in Couriers, a customer's bKash or bank payment as "Sales money received"). Entries marked auto come from restocks, assets, marketing and payouts and are changed where they were made.</p>
      </>}
      {form && <EntryModal form={form} onClose={() => setForm(null)} title={form.id ? 'Edit entry' : 'Cash book entry'} />}
      {transfer && <TransferModal onClose={() => setTransfer(false)} />}
    </Card>
  );
}
