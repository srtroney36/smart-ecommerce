// People and pay: who works for the business, what each is owed for a month, and the payments made.
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, Modal, Spinner, Stat, Table, Td, Textarea, Toggle } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { day, taka, todayStr } from '../../lib/format.ts';
import { AccountSelect, accountParam, monthLabel, monthOf, useRefreshBooks, type Ledger } from './shared.tsx';

type Employee = { id: string; name: string; role: string | null; phone: string | null; monthly_salary: number; joined_at: string | null; notes: string | null; is_active: boolean; paid: number; due: number };
type Data = { month: string; employees: Employee[]; totals: { salaries: number; paid: number; due: number } };

export function Payroll() {
  const can = useCan();
  const [month, setMonth] = useState(monthOf(todayStr()));
  const q = useQuery({ queryKey: ['books', 'employees', month], queryFn: () => api<Data>('/admin/accounting/employees', { query: { month } }) });
  const history = useQuery({ queryKey: ['books', 'ledger', 'salary', month], queryFn: () => api<Ledger>('/admin/accounting/ledger', { query: { category: 'salary', period: month, limit: 200 } }) });
  const [emp, setEmp] = useState<Partial<Employee> | null>(null);
  const [pay, setPay] = useState<Employee | null>(null);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Field label="Month"><Input type="month" className="w-44" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} /></Field>
        <span className="text-sm text-ink-mute">{monthLabel(month)}</span>
      </div>
      {!q.data ? <Spinner /> : <>
        <div className="grid gap-4 sm:grid-cols-3">
          <Stat label="Monthly salaries" value={taka(q.data.totals.salaries)} hint="Everyone currently working" />
          <Stat label="Paid for this month" value={taka(q.data.totals.paid)} />
          <Stat label="Still to pay" value={taka(q.data.totals.due)} tone={q.data.totals.due > 0 ? 'bad' : 'good'} />
        </div>
        <Card title="Team" padded={false} actions={can('accounting:write') && <Button size="sm" variant="primary" onClick={() => setEmp({ is_active: true, monthly_salary: 0 })}>+ Employee</Button>}>
          {!q.data.employees.length ? <Empty title="No employees yet">Add the people you pay a salary, then pay them from here each month.</Empty> : <Table head={['Name', 'Salary', 'Paid this month', 'Still to pay', '']}>
            {q.data.employees.map((e) => (
              <tr key={e.id} className={e.is_active ? '' : 'opacity-50'}>
                <Td>{e.name}{e.role && <span className="ml-2 text-xs text-ink-mute">{e.role}</span>}{!e.is_active && <Badge className="ml-2">left</Badge>}</Td>
                <Td className="tabular-nums">{taka(e.monthly_salary)}</Td><Td className="tabular-nums">{taka(e.paid)}</Td>
                <Td className={`tabular-nums ${e.due > 0 ? 'font-medium text-amber-700' : 'text-emerald-700'}`}>{e.is_active ? (e.due > 0 ? taka(e.due) : 'paid') : '—'}</Td>
                <Td className="whitespace-nowrap text-right">{can('accounting:write') && <>
                  {e.is_active && <Button size="sm" variant="primary" onClick={() => setPay(e)}>Pay</Button>} <Button size="sm" variant="ghost" onClick={() => setEmp(e)}>Edit</Button></>}</Td></tr>))}</Table>}
        </Card>
        <Card title={`Payments for ${monthLabel(month)}`} padded={false}>
          {!history.data?.entries.length ? <Empty title="No salary paid for this month yet" /> : <Table head={['Paid on', 'To', 'From account', 'Amount']}>
            {history.data.entries.map((e) => <tr key={e.id}><Td>{day(e.entry_date)}</Td><Td>{e.employee_name ?? e.description}</Td><Td>{e.account_name}</Td><Td className="tabular-nums">{taka(e.amount)}</Td></tr>)}</Table>}
          <p className="px-4 py-2 text-xs text-ink-mute">Each payment comes out of the account you choose and counts as an expense in the month it is for. Wrong payment? Delete it in the Cash book.</p>
        </Card>
      </>}
      {emp && <EmployeeModal initial={emp} onClose={() => setEmp(null)} />}
      {pay && <PayModal emp={pay} month={month} onClose={() => setPay(null)} />}
    </div>
  );
}

function EmployeeModal({ initial, onClose }: { initial: Partial<Employee>; onClose: () => void }) {
  const refresh = useRefreshBooks();
  const [f, setF] = useState({ name: initial.name ?? '', role: initial.role ?? '', phone: initial.phone ?? '', salary: String(initial.monthly_salary ?? 0), joined: initial.joined_at ?? '', notes: initial.notes ?? '', active: initial.is_active ?? true });
  const save = useMutation({
    mutationFn: () => post(initial.id ? `/admin/accounting/employees/${initial.id}` : '/admin/accounting/employees', {
      name: f.name, role: f.role || null, phone: f.phone || null, monthly_salary: Number(f.salary) || 0, joined_at: f.joined || null, notes: f.notes || null, is_active: f.active }),
    onSuccess: () => { refresh(); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={initial.id ? 'Edit employee' : 'Add employee'} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={save.isPending} disabled={!f.name.trim()} onClick={() => save.mutate()}>Save</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
        <Field label="Role"><Input value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} placeholder="Packer, designer…" /></Field>
        <Field label="Monthly salary (৳)"><Input type="number" value={f.salary} onChange={(e) => setF({ ...f, salary: e.target.value })} /></Field>
        <Field label="Phone"><Input value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
        <Field label="Joined"><Input type="date" value={f.joined} onChange={(e) => setF({ ...f, joined: e.target.value })} /></Field>
        <div className="flex items-end"><Toggle checked={f.active} onChange={(v) => setF({ ...f, active: v })} label="Currently working" /></div>
        <Field label="Notes" className="sm:col-span-2"><Textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} rows={2} /></Field>
        <div className="sm:col-span-2"><ErrorNote error={save.error} /></div>
      </div>
    </Modal>
  );
}

function PayModal({ emp, month, onClose }: { emp: Employee; month: string; onClose: () => void }) {
  const refresh = useRefreshBooks();
  const [f, setF] = useState({ amount: String(emp.due || emp.monthly_salary), entry_date: todayStr(), account: '', note: '' });
  const save = useMutation({ mutationFn: () => post('/admin/accounting/payroll/pay', { employee_id: emp.id, period: month, amount: Number(f.amount), entry_date: f.entry_date, account_id: accountParam(f.account) ?? null, note: f.note || null }), onSuccess: () => { refresh(); onClose(); } });
  return (
    <Modal open onClose={onClose} title={`Pay ${emp.name} · ${monthLabel(month)}`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={save.isPending} disabled={!Number(f.amount)} onClick={() => save.mutate()}>Pay</Button></>}>
      <p className="mb-3 text-sm text-ink-soft">Salary {taka(emp.monthly_salary)} · already paid {taka(emp.paid)} · still to pay {taka(emp.due)}. Pay part now and the rest later if you need to; a bonus is just a payment above the salary.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Amount (৳)"><Input type="number" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} autoFocus /></Field>
        <Field label="Date paid"><Input type="date" value={f.entry_date} onChange={(e) => setF({ ...f, entry_date: e.target.value })} /></Field>
        <Field label="Paid from" className="sm:col-span-2"><AccountSelect value={f.account} onChange={(v) => setF({ ...f, account: v })} /></Field>
        <Field label="Note" className="sm:col-span-2"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. first half, bonus" /></Field>
        <div className="sm:col-span-2"><ErrorNote error={save.error} /></div>
      </div>
    </Modal>
  );
}
