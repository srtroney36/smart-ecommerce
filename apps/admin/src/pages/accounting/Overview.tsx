// The first screen: where the money is, what the business is worth, what it earned this period, month by month.
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Button, Card, ErrorNote, Field, Input, Modal, Select, Spinner, Stat, Table, Td } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { label, taka, todayStr } from '../../lib/format.ts';
import { monthLabel, useAccounts, useCategories, useRefreshBooks, type Account, type Range } from './shared.tsx';

type Dash = {
  start_date: string | null; accounts: Account[]; cash_on_hand: number; courier_balance: number; couriers: { courier: string; label: string; balance: number }[];
  supplier_advances: number; stock_value: number; fixed_assets: number; net_worth: number;
  capital: { invested: number; drawn: number; net: number }; opening_total: number;
  check: { earned_by_net_worth: number; profit_since_start: number | null; difference: number | null };
  period: { from: string; to: string; cash_in: number; cash_out: number; profit: {
    orders: number; revenue: number; cost_of_goods: number; courier_cost: number; return_cost: number; stock_write_offs: number; stock_found: number; gross_profit: number; gross_margin: number | null;
    expenses: { category: string; amount: number }[]; operating_expenses: number; other_income: number; courier_adjustments: number; net_profit: number; delivery_margin: number } };
};

export function Overview({ range, goto }: { range: Range; goto: (t: 'setup' | 'couriers' | 'cash') => void }) {
  const can = useCan();
  const q = useQuery({ queryKey: ['books', 'dashboard', range], queryFn: () => api<Dash>('/admin/accounting/dashboard', { query: range }) });
  const cats = useCategories();
  const [count, setCount] = useState<Account | null>(null);
  if (!q.data) return <Spinner />;
  const d = q.data;
  const p = d.period.profit;
  const catLabel = (k: string) => cats.data?.categories.find((c) => c.key === k)?.label ?? label(k);
  const worth: [string, number, string?][] = [['Cash, bank and bKash', d.cash_on_hand], ['Held by couriers', d.courier_balance, 'Delivered parcels the courier has not paid out yet'], ['Stock', d.stock_value, 'At what it cost'],
    ['Advances to suppliers', d.supplier_advances], ['Fixed assets', d.fixed_assets]];
  const gap = d.check.difference;
  return (
    <div className="space-y-4">
      {!d.start_date && can('accounting:manage') && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Set when your books start and what each account held on that day, so the numbers below are right from day one. <button className="font-medium underline" onClick={() => goto('setup')}>Open Setup</button>
        </div>)}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Money you hold" value={taka(d.cash_on_hand)} hint="Cash, bank and bKash together" tone={d.cash_on_hand < 0 ? 'bad' : undefined} />
        <Stat label="Held by couriers" value={taka(d.courier_balance)} hint="Not yet cashed out to you" />
        <Stat label="Stock value" value={taka(d.stock_value)} hint="At what it cost (FIFO)" />
        <Stat label="Business net worth" value={taka(d.net_worth)} hint={`Partners put in ${taka(d.capital.net)} net`} tone={d.net_worth < 0 ? 'bad' : 'good'} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Where your money is" padded={false} actions={can('accounting:write') && <Button size="sm" onClick={() => goto('cash')}>Move or count money</Button>}>
          <Table head={['Account', 'Balance', '']}>
            {d.accounts.filter((a) => a.is_active || a.balance !== 0).map((a) => (
              <tr key={a.id}><Td>{a.name}{!a.is_active && <Badge className="ml-1">not in use</Badge>}</Td><Td className={`tabular-nums ${a.balance < 0 ? 'text-red-600' : ''}`}>{taka(a.balance)}</Td>
                <Td className="text-right">{can('accounting:write') && <Button size="sm" variant="ghost" onClick={() => setCount(a)}>Count</Button>}</Td></tr>))}
            {d.couriers.filter((c) => c.balance !== 0).map((c) => (
              <tr key={c.courier} className="text-ink-soft"><Td>With {c.label}</Td><Td className="tabular-nums">{taka(c.balance)}</Td><Td className="text-right"><Button size="sm" variant="ghost" onClick={() => goto('couriers')}>Open</Button></Td></tr>))}
          </Table>
        </Card>

        <Card title="What the business is worth">
          <dl className="space-y-1.5 text-sm">
            {worth.map(([k, v, h]) => <div key={k} className="flex justify-between"><dt>{k}{h && <span className="ml-1 text-xs text-ink-mute">{h}</span>}</dt><dd className="tabular-nums">{taka(v)}</dd></div>)}
            <div className="flex justify-between border-t border-line pt-1.5 text-base font-semibold"><dt>Net worth</dt><dd className="tabular-nums">{taka(d.net_worth)}</dd></div>
            <div className="flex justify-between text-xs text-ink-mute"><dt>of which partners put in (net of withdrawals)</dt><dd className="tabular-nums">{taka(d.capital.net)}</dd></div>
          </dl>
          {d.start_date && (
            <div className={`mt-3 rounded-lg px-3 py-2 text-xs ${gap !== null && Math.abs(gap) > 1 ? 'bg-amber-50 text-amber-900' : 'bg-slate-50 text-ink-soft'}`}>
              <b>Books check.</b> Since {d.start_date} the business grew by <b>{taka(d.check.earned_by_net_worth)}</b> beyond what partners put in; the profit report says it earned <b>{taka(d.check.profit_since_start)}</b>.{' '}
              {gap !== null && Math.abs(gap) > 1
                ? (gap < 0 ? `${taka(-gap)} of earnings is not in your accounts yet: a payment, a payout or a sale's money has not been recorded.` : `Your accounts hold ${taka(gap)} more than the sales explain: an entry may be recorded twice or a cost missing.`)
                : 'They agree, so nothing looks missing.'}
            </div>)}
        </Card>
      </div>

      <Card title={`Profit & loss · ${range.from} to ${range.to}`}>
        <dl className="max-w-xl space-y-1.5 text-sm">
          {([['Revenue', p.revenue, `${p.orders} orders`], ['Cost of goods sold', -p.cost_of_goods], ['Courier charges', -p.courier_cost], ['Returns', -p.return_cost], ['Stock damaged or lost', -p.stock_write_offs], ['Stock found in counts', p.stock_found]] as [string, number, string?][])
            .filter(([k, v]) => v !== 0 || k === 'Revenue' || k === 'Cost of goods sold')
            .map(([k, v, h]) => <div key={k} className="flex justify-between"><dt>{k}{h && <span className="ml-1 text-xs text-ink-mute">{h}</span>}</dt><dd className="tabular-nums">{taka(v)}</dd></div>)}
          <div className="flex justify-between border-t border-line pt-1.5 font-semibold"><dt>Gross profit {p.gross_margin !== null && <span className="text-xs font-normal text-ink-mute">({p.gross_margin}%)</span>}</dt><dd className="tabular-nums">{taka(p.gross_profit)}</dd></div>
          {p.expenses.map((e) => <div key={e.category} className="flex justify-between"><dt>{catLabel(e.category)}</dt><dd className="tabular-nums">{taka(-e.amount)}</dd></div>)}
          {p.other_income > 0 && <div className="flex justify-between"><dt>Other income</dt><dd className="tabular-nums">{taka(p.other_income)}</dd></div>}
          {p.courier_adjustments !== 0 && <div className="flex justify-between"><dt>Courier deductions and corrections</dt><dd className="tabular-nums">{taka(p.courier_adjustments)}</dd></div>}
          <div className={`flex justify-between border-t border-line pt-1.5 text-base font-semibold ${p.net_profit < 0 ? 'text-red-600' : 'text-emerald-700'}`}><dt>Net profit</dt><dd className="tabular-nums">{taka(p.net_profit)}</dd></div>
          <div className="flex justify-between pt-1 text-xs text-ink-mute"><dt>Money in / out of your accounts in these dates</dt><dd className="tabular-nums">{taka(d.period.cash_in)} / {taka(d.period.cash_out)}</dd></div>
        </dl>
        <p className="mt-3 max-w-xl text-xs text-ink-mute">Revenue, cost of goods, courier charges and returns come from your orders (the same figures as Reports). Everything below gross profit is what you recorded here. Buying stock, advances, assets, partner money and transfers are not expenses.</p>
      </Card>

      <Monthly />
      {count && <CountModal account={count} onClose={() => setCount(null)} />}
    </div>
  );
}

function Monthly() {
  const q = useQuery({ queryKey: ['books', 'monthly'], queryFn: () => api<{ months: { month: string; orders: number; revenue: number; gross_profit: number; expenses: number; net_profit: number; cash_in: number; cash_out: number }[] }>('/admin/accounting/monthly', { query: { months: 6 } }) });
  return (
    <Card title="Month by month" padded={false}>
      {!q.data ? <Spinner /> : <Table head={['Month', 'Orders', 'Revenue', 'Gross profit', 'Spent running the business', 'Net profit', 'Money in', 'Money out']}>
        {q.data.months.map((m) => (
          <tr key={m.month}><Td>{monthLabel(m.month)}</Td><Td>{m.orders}</Td><Td className="tabular-nums">{taka(m.revenue)}</Td><Td className="tabular-nums">{taka(m.gross_profit)}</Td><Td className="tabular-nums">{taka(m.expenses)}</Td>
            <Td className={`tabular-nums font-medium ${m.net_profit < 0 ? 'text-red-600' : 'text-emerald-700'}`}>{taka(m.net_profit)}</Td><Td className="tabular-nums">{taka(m.cash_in)}</Td><Td className="tabular-nums">{taka(m.cash_out)}</Td></tr>))}
      </Table>}
    </Card>
  );
}

// "Count your money": what the account really holds. Any gap is written down so it can never hide.
export function CountModal({ account, onClose }: { account: Account; onClose: () => void }) {
  const refresh = useRefreshBooks();
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const diff = counted === '' ? null : Math.round((Number(counted) - account.balance) * 100) / 100;
  const m = useMutation({ mutationFn: () => post('/admin/accounting/reconcile', { account_id: account.id, counted: Number(counted), note: note || null }), onSuccess: () => { refresh(); onClose(); } });
  return (
    <Modal open onClose={onClose} title={`Count: ${account.name}`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} disabled={counted === ''} onClick={() => m.mutate()}>Save count</Button></>}>
      <p className="mb-3 text-sm text-ink-soft">The books say <b>{taka(account.balance)}</b>. Check the drawer, the bank app or bKash and type what is really there.</p>
      <div className="space-y-3">
        <Field label="What it really holds"><Input type="number" value={counted} onChange={(e) => setCounted(e.target.value)} autoFocus /></Field>
        {diff !== null && <p className={`text-sm ${diff === 0 ? 'text-emerald-700' : 'text-amber-800'}`}>{diff === 0 ? 'Matches the books.' : diff < 0 ? `${taka(-diff)} less than the books: it will be written down as a cash shortage.` : `${taka(diff)} more than the books: it will be written down as extra cash.`}</p>}
        <Field label="Note (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <ErrorNote error={m.error} />
      </div>
    </Modal>
  );
}

export function TransferModal({ onClose }: { onClose: () => void }) {
  const refresh = useRefreshBooks();
  const accounts = useAccounts();
  const list = accounts.data?.accounts.filter((a) => a.is_active) ?? [];
  const [f, setF] = useState({ from: '', to: '', amount: '', entry_date: todayStr(), note: '' });
  const from = f.from || list[0]?.id || '', to = f.to || list.find((a) => a.id !== from)?.id || '';
  const m = useMutation({ mutationFn: () => post('/admin/accounting/transfers', { from_account_id: from, to_account_id: to, amount: Number(f.amount), entry_date: f.entry_date, note: f.note || null }), onSuccess: () => { refresh(); onClose(); } });
  return (
    <Modal open onClose={onClose} title="Move money between accounts" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} disabled={!Number(f.amount)} onClick={() => m.mutate()}>Move</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="From"><Select value={from} onChange={(e) => setF({ ...f, from: e.target.value })}>{list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
        <Field label="To"><Select value={to} onChange={(e) => setF({ ...f, to: e.target.value })}>{list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select></Field>
        <Field label="Amount"><Input type="number" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} autoFocus /></Field>
        <Field label="Date"><Input type="date" value={f.entry_date} onChange={(e) => setF({ ...f, entry_date: e.target.value })} /></Field>
        <Field label="Note" className="sm:col-span-2" hint="Withdrawing from the bank to the drawer, topping up bKash. It is not income and not an expense."><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <div className="sm:col-span-2"><ErrorNote error={m.error} /></div>
      </div>
    </Modal>
  );
}
