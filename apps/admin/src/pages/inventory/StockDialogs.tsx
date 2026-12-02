// Restock and count / write-off, for one variant: from the Stock page, and from a product's window (so its stock is
// changed where you see it, through the same books: a batch with its cost, or a movement with its reason).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, ErrorNote, Field, Input, Modal, Select, Tabs, Toggle } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { taka, todayStr } from '../../lib/format.ts';
import { AccountSelect, accountParam } from '../accounting/shared.tsx';

export type StockVariant = { id: string; product_title: string; title: string; cost_price: number; stock_on_hand: number };

export function RestockModal({ v, onClose, onDone }: { v: StockVariant; onClose: () => void; onDone?: () => void }) {
  const qc = useQueryClient();
  const suppliers = useQuery({ queryKey: ['suppliers'], queryFn: () => api<{ suppliers: { id: string; name: string; is_active: boolean }[] }>('/admin/suppliers') });
  const [f, setF] = useState({ quantity: '', unit_cost: String(v.cost_price || ''), freight_total: '', supplier_id: '', received_at: todayStr(), note: '', paid: true, update_cost_price: true, account: '', advance: '' });
  const qty = Number(f.quantity) || 0;
  const landed = qty ? (Number(f.unit_cost) * qty + Number(f.freight_total || 0)) / qty : 0;
  // What this supplier already holds of ours (an advance or deposit paid before the goods came).
  const adv = useQuery({ queryKey: ['books', 'advance', f.supplier_id], enabled: !!f.supplier_id, retry: false,
    queryFn: () => api<{ balance: number }>(`/admin/accounting/supplier-advances/${f.supplier_id}`) });
  const available = f.supplier_id ? adv.data?.balance ?? 0 : 0;
  const total = Math.round(landed * qty * 100) / 100;
  const applied = Math.min(Number(f.advance) || 0, total);
  const m = useMutation({
    mutationFn: () => post('/admin/inventory/restock', { variant_id: v.id, quantity: qty, unit_cost: Number(f.unit_cost), freight_total: Number(f.freight_total || 0), supplier_id: f.supplier_id || null,
      received_at: f.received_at, note: f.note || null, paid: f.paid, update_cost_price: f.update_cost_price,
      account_id: accountParam(f.account) ?? null, advance_applied: applied }),
    onSuccess: () => { for (const k of ['inventory', 'product', 'products', 'products-summary', 'books']) qc.invalidateQueries({ queryKey: [k] }); onDone?.(); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={`Restock: ${v.product_title}${v.title !== 'Default' ? ` · ${v.title}` : ''}`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} disabled={!qty} onClick={() => m.mutate()}>Add to stock</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Quantity received"><Input type="number" min={1} value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} autoFocus /></Field>
        <Field label="Cost per unit"><Input type="number" min={0} value={f.unit_cost} onChange={(e) => setF({ ...f, unit_cost: e.target.value })} /></Field>
        <Field label="Freight for the whole batch"><Input type="number" min={0} value={f.freight_total} onChange={(e) => setF({ ...f, freight_total: e.target.value })} /></Field>
        <Field label="Received on"><Input type="date" value={f.received_at} onChange={(e) => setF({ ...f, received_at: e.target.value })} /></Field>
        <Field label="Supplier" className="sm:col-span-2"><Select value={f.supplier_id} onChange={(e) => setF({ ...f, supplier_id: e.target.value })}><option value="">—</option>{suppliers.data?.suppliers.filter((s) => s.is_active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label="Note" className="sm:col-span-2"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        {available > 0 && <Field label={`Use the advance already paid (${taka(available)} with this supplier)`} className="sm:col-span-2" hint="Only the rest is paid from your account now">
          <div className="flex gap-2"><Input type="number" min={0} max={available} value={f.advance} onChange={(e) => setF({ ...f, advance: e.target.value })} /><Button onClick={() => setF({ ...f, advance: String(Math.min(available, total)) })}>Use all</Button></div></Field>}
        {f.paid && <Field label="Paid from" className="sm:col-span-2"><AccountSelect value={f.account} onChange={(v) => setF({ ...f, account: v })} /></Field>}
      </div>
      {qty > 0 && <p className="mt-3 text-sm">Landed cost per unit: <b>{taka(Math.round(landed * 100) / 100)}</b> · total {taka(total)}{applied > 0 && <> · advance used {taka(applied)} · <b>pay now {taka(Math.round((total - applied) * 100) / 100)}</b></>}</p>}
      <div className="mt-3 space-y-2">
        <Toggle checked={f.paid} onChange={(x) => setF({ ...f, paid: x })} label="Paid now from one of your accounts" hint="Takes the money out of the account and records the stock purchase in the cash book" />
        <Toggle checked={f.update_cost_price} onChange={(x) => setF({ ...f, update_cost_price: x })} label="Use this as the product's cost price" />
      </div>
      <ErrorNote error={m.error} />
    </Modal>
  );
}

export function AdjustModal({ v, onClose, onDone }: { v: StockVariant; onClose: () => void; onDone?: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ mode: 'count', counted: String(v.stock_on_hand), delta: '', reason: 'damage', note: '' });
  const m = useMutation({
    mutationFn: () => post('/admin/inventory/adjust', f.mode === 'count'
      ? { variant_id: v.id, counted: Number(f.counted), reason: 'count', note: f.note || null }
      : { variant_id: v.id, delta: -Math.abs(Number(f.delta)), reason: f.reason, note: f.note || null }),
    onSuccess: () => { for (const k of ['inventory', 'product', 'products', 'products-summary']) qc.invalidateQueries({ queryKey: [k] }); onDone?.(); onClose(); },
  });
  return (
    <Modal open onClose={onClose} title={`Stock count / write-off: ${v.product_title}`} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>Save</Button></>}>
      <Tabs value={f.mode} onChange={(mode) => setF({ ...f, mode })} tabs={[{ value: 'count', label: 'I counted the shelf' }, { value: 'writeoff', label: 'Write off units' }]} />
      <div className="mt-3 grid gap-3">
        {f.mode === 'count'
          ? <Field label="Units actually on the shelf" hint={`The system says ${v.stock_on_hand}. Extra units get a cost layer at the cost price; missing ones are written off.`}><Input type="number" min={0} value={f.counted} onChange={(e) => setF({ ...f, counted: e.target.value })} /></Field>
          : <>
            <Field label="How many"><Input type="number" min={1} value={f.delta} onChange={(e) => setF({ ...f, delta: e.target.value })} /></Field>
            <Field label="Why"><Select value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })}><option value="damage">Damaged</option><option value="shrinkage">Lost / stolen</option><option value="adjustment">Other</option></Select></Field>
          </>}
        <Field label="Note"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
      <ErrorNote error={m.error} />
    </Modal>
  );
}
