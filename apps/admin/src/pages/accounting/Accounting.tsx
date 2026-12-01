// The books: cash on hand, profit, net worth; the cash book; partners' capital; fixed assets; marketing spend.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, Modal, PageHeader, Select, Spinner, Stat, Table, Tabs, Td, Toggle } from '../../components/ui.tsx';
import { api, del, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { day, label, taka, todayStr } from '../../lib/format.ts';

type Cat = { key: string; label: string; klass: string; direction: string; help: string; manual: boolean; needs_partner?: boolean };
const monthStart = () => `${todayStr().slice(0, 8)}01`;

export function Accounting() {
  const [tab, setTab] = useState<'overview' | 'cash' | 'partners' | 'assets' | 'marketing'>('overview');
  const [range, setRange] = useState({ from: monthStart(), to: todayStr() });
  return (
    <>
      <PageHeader title="Accounting" subtitle="Money the business moved, beyond what orders already know." actions={<>
        <Input type="date" className="w-40" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} aria-label="From" />
        <Input type="date" className="w-40" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} aria-label="To" /></>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'overview', label: 'Overview' }, { value: 'cash', label: 'Cash book' }, { value: 'partners', label: 'Partners' }, { value: 'assets', label: 'Fixed assets' }, { value: 'marketing', label: 'Marketing' }]} />
      <div className="mt-4">
        {tab === 'overview' && <Overview range={range} />}{tab === 'cash' && <CashBook range={range} />}{tab === 'partners' && <Partners />}
        {tab === 'assets' && <Assets />}{tab === 'marketing' && <Marketing range={range} />}
      </div>
    </>
  );
}

function Overview({ range }: { range: { from: string; to: string } }) {
  const q = useQuery({ queryKey: ['accounting', 'dashboard', range], queryFn: () => api<{ cash_on_hand: number; stock_value: number; fixed_assets: number; net_worth: number; capital: { invested: number; drawn: number; net: number };
    period: { profit: { orders: number; revenue: number; cost_of_goods: number; courier_cost: number; return_cost: number; packaging_cost: number; gross_profit: number; gross_margin: number | null;
      expenses: { category: string; amount: number }[]; operating_expenses: number; other_income: number; net_profit: number; delivery_margin: number } } }>('/admin/accounting/dashboard', { query: range }) });
  if (!q.data) return <Spinner />;
  const d = q.data;
  const p = d.period.profit;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Cash on hand" value={taka(d.cash_on_hand)} hint="Collected from orders + cash book" tone={d.cash_on_hand < 0 ? 'bad' : undefined} />
        <Stat label="Stock value" value={taka(d.stock_value)} hint="At what it cost (FIFO)" />
        <Stat label="Fixed assets" value={taka(d.fixed_assets)} />
        <Stat label="Net worth" value={taka(d.net_worth)} hint={`Partners put in ${taka(d.capital.net)} net`} />
      </div>
      <Card title={`Profit & loss · ${range.from} to ${range.to}`}>
        <dl className="max-w-xl space-y-1.5 text-sm">
          {[['Revenue', p.revenue, `${p.orders} orders`], ['Cost of goods sold', -p.cost_of_goods], ['Courier charges', -p.courier_cost], ['Returns', -p.return_cost], ['Packaging (per parcel)', -p.packaging_cost]]
            .map(([k, v, h]) => <div key={k as string} className="flex justify-between"><dt>{k}{h ? <span className="ml-1 text-xs text-ink-mute">{h}</span> : null}</dt><dd className="tabular-nums">{taka(v as number)}</dd></div>)}
          <div className="flex justify-between border-t border-line pt-1.5 font-semibold"><dt>Gross profit {p.gross_margin !== null && <span className="text-xs font-normal text-ink-mute">({p.gross_margin}%)</span>}</dt><dd className="tabular-nums">{taka(p.gross_profit)}</dd></div>
          {p.expenses.map((e) => <div key={e.category} className="flex justify-between"><dt>{label(e.category)}</dt><dd className="tabular-nums">{taka(-e.amount)}</dd></div>)}
          {p.other_income > 0 && <div className="flex justify-between"><dt>Other income</dt><dd className="tabular-nums">{taka(p.other_income)}</dd></div>}
          <div className={`flex justify-between border-t border-line pt-1.5 text-base font-semibold ${p.net_profit < 0 ? 'text-red-600' : 'text-emerald-700'}`}><dt>Net profit</dt><dd className="tabular-nums">{taka(p.net_profit)}</dd></div>
          <div className="flex justify-between text-xs text-ink-mute"><dt>Delivery margin (charged − courier cost)</dt><dd>{taka(p.delivery_margin)}</dd></div>
        </dl>
      </Card>
    </div>
  );
}

function CashBook({ range }: { range: { from: string; to: string } }) {
  const qc = useQueryClient();
  const can = useCan();
  const cats = useQuery({ queryKey: ['acct-cats'], queryFn: () => api<{ categories: Cat[] }>('/admin/accounting/categories') });
  const partners = useQuery({ queryKey: ['partners'], queryFn: () => api<{ partners: { id: string; name: string }[] }>('/admin/accounting/partners') });
  const q = useQuery({ queryKey: ['ledger', range], queryFn: () => api<{ entries: { id: string; entry_date: string; direction: string; category: string; amount: number; description: string | null; partner_name: string | null; source_type: string }[]; cash_in: number; cash_out: number }>('/admin/accounting/ledger', { query: { ...range, limit: 300 } }) });
  const [f, setF] = useState<{ id?: string; entry_date: string; category: string; amount: string; description: string; reference: string; partner_id: string } | null>(null);
  const save = useMutation({ mutationFn: () => post(f!.id ? `/admin/accounting/ledger/${f!.id}` : '/admin/accounting/ledger', { ...f, amount: Number(f!.amount), partner_id: f!.partner_id || null, description: f!.description || null, reference: f!.reference || null }),
    onSuccess: () => { setF(null); qc.invalidateQueries({ queryKey: ['ledger'] }); qc.invalidateQueries({ queryKey: ['accounting'] }); } });
  const remove = useMutation({ mutationFn: (id: string) => del(`/admin/accounting/ledger/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['ledger'] }) });
  const cat = cats.data?.categories.find((c) => c.key === f?.category);
  return (
    <Card title="Cash book" padded={false} actions={can('accounting:write') && <Button size="sm" variant="primary" onClick={() => setF({ entry_date: todayStr(), category: 'other_expense', amount: '', description: '', reference: '', partner_id: '' })}>+ Entry</Button>}>
      {q.data && <div className="flex gap-6 border-b border-line px-4 py-2 text-sm"><span>In: <b className="text-emerald-700">{taka(q.data.cash_in)}</b></span><span>Out: <b className="text-red-600">{taka(q.data.cash_out)}</b></span></div>}
      {!q.data?.entries.length ? <Empty title="No entries in these dates" /> : <Table head={['Date', 'Category', 'What', 'Amount', '']}>{q.data.entries.map((e) => (
        <tr key={e.id}><Td>{day(e.entry_date)}</Td><Td>{cats.data?.categories.find((c) => c.key === e.category)?.label ?? e.category}{e.source_type !== 'manual' && <Badge className="ml-1">from {label(e.source_type)}</Badge>}</Td>
          <Td>{e.description}{e.partner_name ? ` · ${e.partner_name}` : ''}</Td><Td className={`tabular-nums ${e.direction === 'in' ? 'text-emerald-700' : ''}`}>{e.direction === 'in' ? '+' : '−'}{taka(e.amount)}</Td>
          <Td>{e.source_type === 'manual' && can('accounting:delete') && <button className="text-xs text-red-600" onClick={() => confirm('Delete this entry?') && remove.mutate(e.id)}>Delete</button>}</Td></tr>))}</Table>}
      <Modal open={!!f} onClose={() => setF(null)} title="Cash book entry" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Save</Button>}>
        {f && <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Date"><Input type="date" value={f.entry_date} onChange={(e) => setF({ ...f, entry_date: e.target.value })} /></Field>
          <Field label="Amount"><Input type="number" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label="Category" className="sm:col-span-2" hint={cat?.help}><Select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{cats.data?.categories.filter((c) => c.manual).map((c) => <option key={c.key} value={c.key}>{c.label} ({c.direction === 'in' ? 'money in' : 'money out'})</option>)}</Select></Field>
          {cat?.needs_partner && <Field label="Partner" className="sm:col-span-2"><Select value={f.partner_id} onChange={(e) => setF({ ...f, partner_id: e.target.value })}><option value="">Choose…</option>{partners.data?.partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>}
          <Field label="What for" className="sm:col-span-2"><Input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
          <Field label="Reference" className="sm:col-span-2"><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
          <div className="sm:col-span-2"><ErrorNote error={save.error} /></div></div>}
      </Modal>
      <p className="px-4 py-2 text-xs text-ink-mute">Sales, customer payments, refunds and courier fees are not entered here: orders already record them. Restocks, assets and ad spend write their own rows.</p>
    </Card>
  );
}

function Partners() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['partners'], queryFn: () => api<{ partners: { id: string; name: string; phone: string | null; is_active: boolean; invested: number; drawn: number; net: number }[] }>('/admin/accounting/partners') });
  const [f, setF] = useState<{ id?: string; name: string; phone: string; is_active: boolean } | null>(null);
  const save = useMutation({ mutationFn: () => post(f!.id ? `/admin/accounting/partners/${f!.id}` : '/admin/accounting/partners', { ...f, phone: f!.phone || null }), onSuccess: () => { setF(null); qc.invalidateQueries({ queryKey: ['partners'] }); } });
  return (
    <Card title="Partners" padded={false} actions={<Button size="sm" onClick={() => setF({ name: '', phone: '', is_active: true })}>+ Partner</Button>}>
      <Table head={['Name', 'Put in', 'Took out', 'Net capital', '']}>{q.data?.partners.map((p) => (
        <tr key={p.id}><Td>{p.name}</Td><Td>{taka(p.invested)}</Td><Td>{taka(p.drawn)}</Td><Td className="font-medium">{taka(p.net)}</Td><Td className="text-right"><Button size="sm" variant="ghost" onClick={() => setF({ id: p.id, name: p.name, phone: p.phone ?? '', is_active: p.is_active })}>Edit</Button></Td></tr>))}</Table>
      <p className="px-4 py-2 text-xs text-ink-mute">Record capital and drawings in the cash book; balances add up from there.</p>
      <Modal open={!!f} onClose={() => setF(null)} title="Partner" footer={<Button variant="primary" onClick={() => save.mutate()}>Save</Button>}>
        {f && <div className="space-y-3"><Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field><Field label="Phone"><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
          <Toggle checked={f.is_active} onChange={(v) => setF({ ...f, is_active: v })} label="Active" /><ErrorNote error={save.error} /></div>}
      </Modal>
    </Card>
  );
}

function Assets() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['assets'], queryFn: () => api<{ assets: { id: string; name: string; category: string; purchase_date: string; cost: number; quantity: number; is_disposed: boolean; supplier: string | null; notes: string | null; disposed_at: string | null }[] }>('/admin/accounting/assets') });
  const [f, setF] = useState<any>(null);
  const save = useMutation({ mutationFn: () => post(f.id ? `/admin/accounting/assets/${f.id}` : '/admin/accounting/assets', { ...f, cost: Number(f.cost), purchase_date: f.purchase_date.slice(0, 10), disposed_at: f.disposed_at?.slice(0, 10) || null }),
    onSuccess: () => { setF(null); qc.invalidateQueries({ queryKey: ['assets'] }); } });
  return (
    <Card title="Fixed assets" padded={false} actions={<Button size="sm" onClick={() => setF({ name: '', category: 'equipment', purchase_date: todayStr(), cost: '', quantity: 1, is_disposed: false })}>+ Asset</Button>}>
      {!q.data?.assets.length ? <Empty title="Nothing recorded">Shelving, a camera, a laptop: things the business owns.</Empty> : <Table head={['What', 'Bought', 'Cost', '']}>{q.data.assets.map((a) => (
        <tr key={a.id} className={a.is_disposed ? 'opacity-50' : ''}><Td>{a.name} <span className="text-xs text-ink-mute">{a.category}</span></Td><Td>{day(a.purchase_date)}</Td><Td>{taka(a.cost)}</Td><Td className="text-right"><Button size="sm" variant="ghost" onClick={() => setF(a)}>Edit</Button></Td></tr>))}</Table>}
      <Modal open={!!f} onClose={() => setF(null)} title="Asset" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Save</Button>}>
        {f && <div className="grid gap-3 sm:grid-cols-2"><Field label="What" className="sm:col-span-2"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="Bought on"><Input type="date" value={f.purchase_date.slice(0, 10)} onChange={(e) => setF({ ...f, purchase_date: e.target.value })} /></Field>
          <Field label="Total cost"><Input type="number" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} /></Field>
          <Toggle checked={f.is_disposed} onChange={(v) => setF({ ...f, is_disposed: v, disposed_at: v ? todayStr() : null })} label="Sold or scrapped" /><div className="sm:col-span-2"><ErrorNote error={save.error} /></div></div>}
      </Modal>
    </Card>
  );
}

function Marketing({ range }: { range: { from: string; to: string } }) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['marketing', range], queryFn: () => api<{ spend: { id: string; spend_date: string; platform: string; campaign: string | null; amount: number; messages: number | null }[]; by_platform: { platform: string; amount: number; messages: number | null }[] }>('/admin/accounting/marketing', { query: range }) });
  const [f, setF] = useState<any>(null);
  const save = useMutation({ mutationFn: () => post(f.id ? `/admin/accounting/marketing/${f.id}` : '/admin/accounting/marketing', { ...f, amount: Number(f.amount), messages: f.messages ? Number(f.messages) : null, spend_date: f.spend_date.slice(0, 10) }),
    onSuccess: () => { setF(null); qc.invalidateQueries({ queryKey: ['marketing'] }); } });
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-4">{q.data?.by_platform.map((p) => <Stat key={p.platform} label={p.platform} value={taka(p.amount)} hint={p.messages ? `${p.messages} messages · ${taka(Math.round(Number(p.amount) / p.messages))} each` : undefined} />)}</div>
      <Card title="Ad spend" padded={false} actions={<Button size="sm" onClick={() => setF({ spend_date: todayStr(), platform: 'facebook', campaign: '', amount: '', messages: '' })}>+ Spend</Button>}>
        {!q.data?.spend.length ? <Empty title="No spend in these dates" /> : <Table head={['Date', 'Where', 'Campaign', 'Amount', 'Messages', '']}>{q.data.spend.map((s) => (
          <tr key={s.id}><Td>{day(s.spend_date)}</Td><Td>{s.platform}</Td><Td>{s.campaign}</Td><Td>{taka(s.amount)}</Td><Td>{s.messages ?? '—'}</Td><Td className="text-right"><Button size="sm" variant="ghost" onClick={() => setF(s)}>Edit</Button></Td></tr>))}</Table>}
      </Card>
      <Modal open={!!f} onClose={() => setF(null)} title="Ad spend" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Save</Button>}>
        {f && <div className="grid gap-3 sm:grid-cols-2"><Field label="Date"><Input type="date" value={f.spend_date.slice(0, 10)} onChange={(e) => setF({ ...f, spend_date: e.target.value })} /></Field>
          <Field label="Where"><Select value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}>{['facebook', 'instagram', 'google', 'tiktok', 'youtube', 'influencer', 'print', 'other'].map((p) => <option key={p}>{p}</option>)}</Select></Field>
          <Field label="Campaign"><Input value={f.campaign ?? ''} onChange={(e) => setF({ ...f, campaign: e.target.value })} /></Field>
          <Field label="Amount (৳)"><Input type="number" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
          <Field label="Messages it brought" hint="From the ads manager, optional"><Input type="number" value={f.messages ?? ''} onChange={(e) => setF({ ...f, messages: e.target.value })} /></Field>
          <div className="sm:col-span-2"><ErrorNote error={save.error} /></div></div>}
      </Modal>
    </div>
  );
}
