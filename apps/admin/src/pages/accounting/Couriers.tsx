// Courier money. Each courier keeps what it collected in its app; now and then it pays out to our bank and sends a
// statement of the consignments that payment cleared. Record each payout with that list: it lands in an account, and
// the Courier tab shows what each courier still holds for us and which delivered parcels have not been paid yet.
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, Modal, Select, Spinner, Stat, Table, Td, Textarea } from '../../components/ui.tsx';
import { api, del, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { day, taka, todayStr } from '../../lib/format.ts';
import { AccountSelect, accountParam, splitRefs, useRefreshBooks } from './shared.tsx';

type Courier = { courier: string; label: string; opening: number; delivered: number; payouts: number; adjustments: number; balance: number };
type Payout = { id: string; courier: string; label: string; paid_date: string; amount: number; account_id: string; account_name: string; reference: string | null; note: string | null; consignments: string[];
  parcels: number; unmatched: string[]; expected: number | null; difference: number | null };
type Waiting = { id: string; courier: string; order: string | number; ref: string | null; delivered_at: string; cod: number; fee: number; expected: number };
type Data = { start_date: string | null; couriers: Courier[]; payouts: Payout[]; awaiting: Waiting[]; adjustments: { id: string; courier: string; label: string; adj_date: string; amount: number; note: string | null }[] };

export function Couriers() {
  const can = useCan();
  const refresh = useRefreshBooks();
  const q = useQuery({ queryKey: ['books', 'couriers'], queryFn: () => api<Data>('/admin/accounting/couriers') });
  const [payout, setPayout] = useState<Partial<Payout> & { courier: string } | null>(null);
  const [match, setMatch] = useState<Courier | null>(null);
  const [only, setOnly] = useState('');
  const removePayout = useMutation({ mutationFn: (id: string) => del(`/admin/accounting/couriers/payouts/${id}`), onSuccess: refresh });
  const removeAdj = useMutation({ mutationFn: (id: string) => del(`/admin/accounting/couriers/adjustments/${id}`), onSuccess: refresh });
  if (!q.data) return <Spinner />;
  const d = q.data;
  const waiting = d.awaiting.filter((w) => !only || w.courier === only);
  const total = d.couriers.reduce((s, c) => s + c.balance, 0);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Held by all couriers" value={taka(total)} hint="What they owe you right now" />
        {d.couriers.filter((c) => ['steadfast', 'redx', 'pathao'].includes(c.courier) || c.balance !== 0).map((c) => (
          <div key={c.courier} className="rounded-xl border border-line bg-white p-4 shadow-sm">
            <div className="text-xs font-medium uppercase tracking-wide text-ink-mute">{c.label}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{taka(c.balance)}</div>
            <div className="mt-0.5 text-xs text-ink-mute">delivered {taka(c.delivered)} · paid out {taka(c.payouts)}{c.adjustments !== 0 && ` · corrections ${taka(c.adjustments)}`}</div>
            {can('accounting:write') && <div className="mt-2 flex gap-2"><Button size="sm" variant="primary" onClick={() => setPayout({ courier: c.courier })}>Record payout</Button><Button size="sm" variant="ghost" onClick={() => setMatch(c)}>Match app balance</Button></div>}
          </div>))}
      </div>

      <Card title="Delivered, waiting to be paid out" padded={false} actions={<Select className="w-40" value={only} onChange={(e) => setOnly(e.target.value)}><option value="">All couriers</option>{d.couriers.map((c) => <option key={c.courier} value={c.courier}>{c.label}</option>)}</Select>}>
        {!waiting.length ? <Empty title="Nothing waiting">Every delivered parcel since {d.start_date ?? 'the start'} has been listed in a payout.</Empty> : <Table head={['Order', 'Courier', 'Consignment', 'Delivered', 'COD collected', 'Courier fee', 'You should get']}>
          {waiting.map((w) => <tr key={w.id}><Td>#{w.order}</Td><Td>{d.couriers.find((c) => c.courier === w.courier)?.label ?? w.courier}</Td><Td>{w.ref ?? '—'}</Td><Td>{day(w.delivered_at)}</Td>
            <Td className="tabular-nums">{taka(w.cod)}</Td><Td className="tabular-nums">{taka(w.fee)}</Td><Td className="tabular-nums font-medium">{taka(w.expected)}</Td></tr>)}</Table>}
      </Card>

      <Card title="Payouts received" padded={false} actions={can('accounting:write') && <Button size="sm" variant="primary" onClick={() => setPayout({ courier: only || 'steadfast' })}>+ Payout</Button>}>
        {!d.payouts.length ? <Empty title="No payouts recorded yet">When a courier pays out, record it here with the consignment list from its statement.</Empty> : <Table head={['Date', 'Courier', 'Received into', 'Amount', 'Parcels listed', 'Should have been', 'Difference', '']}>
          {d.payouts.map((p) => (
            <tr key={p.id}><Td className="whitespace-nowrap">{day(p.paid_date)}</Td><Td>{p.label}{p.reference && <div className="text-xs text-ink-mute">{p.reference}</div>}</Td><Td>{p.account_name}</Td><Td className="tabular-nums font-medium">{taka(p.amount)}</Td>
              <Td>{p.consignments.length ? `${p.parcels} of ${p.consignments.length}` : '—'}{p.unmatched.length > 0 && <div className="text-xs text-amber-700" title={p.unmatched.join(', ')}>{p.unmatched.length} not found in orders</div>}</Td>
              <Td className="tabular-nums">{p.expected === null ? '—' : taka(p.expected)}</Td>
              <Td className={`tabular-nums ${p.difference ? 'text-amber-700' : ''}`}>{p.difference === null ? '—' : p.difference === 0 ? 'matches' : taka(p.difference)}</Td>
              <Td className="whitespace-nowrap text-right">{can('accounting:write') && <button className="mr-3 text-xs text-brand" onClick={() => setPayout(p)}>Edit</button>}
                {can('accounting:delete') && <button className="text-xs text-red-600" onClick={() => confirm('Delete this payout? The money leaves the account it was received into.') && removePayout.mutate(p.id)}>Delete</button>}</Td></tr>))}</Table>}
        <p className="px-4 py-2 text-xs text-ink-mute">"Difference" is what the courier paid minus what the listed parcels were worth (COD collected less its fee). A negative number means it deducted something extra, like a return charge.</p>
      </Card>

      {d.adjustments.length > 0 && (
        <Card title="Corrections" padded={false}>
          <Table head={['Date', 'Courier', 'Amount', 'Why', '']}>{d.adjustments.map((a) => (
            <tr key={a.id}><Td>{day(a.adj_date)}</Td><Td>{a.label}</Td><Td className={`tabular-nums ${a.amount < 0 ? 'text-red-600' : 'text-emerald-700'}`}>{taka(a.amount)}</Td><Td>{a.note}</Td>
              <Td className="text-right">{can('accounting:delete') && <button className="text-xs text-red-600" onClick={() => confirm('Remove this correction?') && removeAdj.mutate(a.id)}>Remove</button>}</Td></tr>))}</Table>
        </Card>)}
      {payout && <PayoutModal initial={payout} data={d} onClose={() => setPayout(null)} />}
      {match && <MatchModal courier={match} onClose={() => setMatch(null)} />}
    </div>
  );
}

function PayoutModal({ initial, data, onClose }: { initial: Partial<Payout> & { courier: string }; data: Data; onClose: () => void }) {
  const refresh = useRefreshBooks();
  const [f, setF] = useState({ courier: initial.courier, paid_date: initial.paid_date ?? todayStr(), amount: initial.amount ? String(initial.amount) : '', account: initial.account_id ?? '',
    reference: initial.reference ?? '', note: initial.note ?? '', refs: (initial.consignments ?? []).join('\n') });
  const refs = splitRefs(f.refs);
  const lower = new Set(refs.map((r) => r.toLowerCase()));
  const waiting = data.awaiting.filter((w) => w.courier === f.courier);
  const ticked = waiting.filter((w) => w.ref && lower.has(w.ref.toLowerCase()));
  const expected = ticked.reduce((s, w) => s + w.expected, 0);
  const toggle = (w: Waiting) => {
    if (!w.ref) return;
    const has = lower.has(w.ref.toLowerCase());
    const next = has ? refs.filter((r) => r.toLowerCase() !== w.ref!.toLowerCase()) : [...refs, w.ref];
    setF({ ...f, refs: next.join('\n') });
  };
  const body = { courier: f.courier, paid_date: f.paid_date, amount: Number(f.amount), account_id: accountParam(f.account) ?? null, reference: f.reference || null, note: f.note || null, consignments: refs };
  const save = useMutation({ mutationFn: () => post(initial.id ? `/admin/accounting/couriers/payouts/${initial.id}` : '/admin/accounting/couriers/payouts', body), onSuccess: () => { refresh(); onClose(); } });
  return (
    <Modal wide open onClose={onClose} title={initial.id ? 'Edit payout' : 'Record a courier payout'} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={save.isPending} disabled={!Number(f.amount)} onClick={() => save.mutate()}>Save payout</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Courier"><Select value={f.courier} onChange={(e) => setF({ ...f, courier: e.target.value })}>{data.couriers.map((c) => <option key={c.courier} value={c.courier}>{c.label}</option>)}</Select></Field>
        <Field label="Date received"><Input type="date" value={f.paid_date} onChange={(e) => setF({ ...f, paid_date: e.target.value })} /></Field>
        <Field label="Amount received"><Input type="number" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} autoFocus /></Field>
        <Field label="Received into"><AccountSelect value={f.account} onChange={(v) => setF({ ...f, account: v })} /></Field>
        <Field label="Statement / transaction reference" className="sm:col-span-2"><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        <Field label="Consignments this payment cleared" className="sm:col-span-2" hint="Paste the consignment ids from the courier's statement (separated by spaces, commas or new lines), or tick the parcels below.">
          <Textarea value={f.refs} onChange={(e) => setF({ ...f, refs: e.target.value })} rows={3} /></Field>
        {waiting.length > 0 && (
          <div className="sm:col-span-2 max-h-48 overflow-y-auto rounded-lg border border-line">
            <Table head={['', 'Order', 'Consignment', 'Delivered', 'You should get']}>{waiting.map((w) => (
              <tr key={w.id}><Td><input type="checkbox" disabled={!w.ref} checked={!!w.ref && lower.has(w.ref.toLowerCase())} onChange={() => toggle(w)} /></Td><Td>#{w.order}</Td><Td>{w.ref ?? 'no consignment id'}</Td><Td>{day(w.delivered_at)}</Td><Td className="tabular-nums">{taka(w.expected)}</Td></tr>))}</Table>
          </div>)}
        {ticked.length > 0 && Number(f.amount) > 0 && (
          <p className="sm:col-span-2 text-sm">{ticked.length} listed parcels should pay <b>{taka(expected)}</b>; you are recording <b>{taka(Number(f.amount))}</b>
            {Math.abs(Number(f.amount) - expected) > 0.5 ? <span className="text-amber-700"> ({taka(Number(f.amount) - expected)}: the courier deducted or added something)</span> : <span className="text-emerald-700"> (matches)</span>}.</p>)}
        <Field label="Note" className="sm:col-span-2"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <div className="sm:col-span-2"><ErrorNote error={save.error} /></div>
      </div>
    </Modal>
  );
}

// "My balance in the courier's app is X": the gap to what our books think becomes a visible correction.
function MatchModal({ courier, onClose }: { courier: Courier; onClose: () => void }) {
  const refresh = useRefreshBooks();
  const [target, setTarget] = useState('');
  const [note, setNote] = useState('');
  const diff = target === '' ? null : Math.round((Number(target) - courier.balance) * 100) / 100;
  const save = useMutation({ mutationFn: () => post('/admin/accounting/couriers/adjustments', { courier: courier.courier, target_balance: Number(target), note: note || null }), onSuccess: () => { refresh(); onClose(); } });
  return (
    <Modal open onClose={onClose} title={`Match the ${courier.label} app balance`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={save.isPending} disabled={target === ''} onClick={() => save.mutate()}>Save</Button></>}>
      <p className="mb-3 text-sm text-ink-soft">Your books say {courier.label} holds <b>{taka(courier.balance)}</b> for you. Open the courier's app and type the balance it shows.</p>
      <div className="space-y-3">
        <Field label="Balance in the app"><Input type="number" value={target} onChange={(e) => setTarget(e.target.value)} autoFocus /></Field>
        {diff !== null && <p className="text-sm">{diff === 0 ? <span className="text-emerald-700">Matches your books.</span> : <span className="text-amber-800">{taka(Math.abs(diff))} {diff < 0 ? 'less' : 'more'} than your books: it will be recorded as a correction ({diff < 0 ? 'a cost' : 'extra income'}), so it shows in profit.</span>}</p>}
        <Field label="Why (optional)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. return charges, penalty" /></Field>
        <ErrorNote error={save.error} />
      </div>
    </Modal>
  );
}
