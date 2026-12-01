// Stock: what is on the shelf and what it is worth (FIFO), restocks with their cost, counts and write-offs,
// suppliers, and a health check that the shelf agrees with the books.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, Modal, PageHeader, Select, Spinner, Table, Tabs, Td, Textarea, Toggle } from '../../components/ui.tsx';
import { api, del, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { dateTime, day, label, taka, todayStr } from '../../lib/format.ts';

type V = { id: string; product_id: string; product_title: string; title: string; sku: string | null; thumbnail: string | null; manage_inventory: boolean; stock_on_hand: number;
  stock_reserved: number; available: number; low_stock_threshold: number; price: number; cost_price: number; is_made_to_order: boolean; stock_value: number; uncosted_units: number };

export function Inventory() {
  const [params, setParams] = useSearchParams();
  const tab = (params.get('tab') ?? 'stock') as 'stock' | 'suppliers' | 'health';
  return (
    <>
      <PageHeader title="Stock" subtitle="Every unit in or out is recorded, with what it cost." />
      <Tabs value={tab} onChange={(v) => setParams({ tab: v })} tabs={[{ value: 'stock', label: 'Stock' }, { value: 'suppliers', label: 'Suppliers' }, { value: 'health', label: 'Health check' }]} />
      <div className="mt-4">{tab === 'stock' ? <StockList /> : tab === 'suppliers' ? <Suppliers /> : <Health />}</div>
    </>
  );
}

function StockList() {
  const [params, setParams] = useSearchParams();
  const can = useCan();
  const [q, setQ] = useState('');
  const low = params.get('low') === 'true';
  const list = useQuery({ queryKey: ['inventory', q, low], queryFn: () => api<{ variants: V[]; count: number }>('/admin/inventory', { query: { q, low: low || undefined, limit: 200 } }) });
  const [restock, setRestock] = useState<V | null>(null);
  const [adjust, setAdjust] = useState<V | null>(null);
  const open = params.get('variant');
  const total = list.data?.variants.reduce((s, v) => s + v.stock_value, 0) ?? 0;
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input className="max-w-sm" placeholder="Search product or SKU…" value={q} onChange={(e) => setQ(e.target.value)} />
        <Toggle checked={low} onChange={(v) => { const n = new URLSearchParams(params); if (v) n.set('low', 'true'); else n.delete('low'); setParams(n); }} label="Low stock only" />
        <span className="ml-auto text-sm text-ink-mute">Stock value (FIFO cost): <b className="text-ink">{taka(total)}</b></span>
      </div>
      <Card padded={false}>
        {list.isLoading ? <Spinner /> : !list.data?.variants.length ? <Empty title="Nothing to show" /> : (
          <Table head={['Product', 'On shelf', 'Promised', 'Available', 'Cost', 'Value', '']}>
            {list.data.variants.map((v) => (
              <tr key={v.id} className="hover:bg-slate-50">
                <Td><button className="flex items-center gap-2 text-left" onClick={() => setParams({ tab: 'stock', variant: v.id })}>
                  {v.thumbnail ? <img src={v.thumbnail} alt="" className="h-9 w-9 rounded object-cover" /> : <span className="h-9 w-9 rounded bg-slate-100" />}
                  <span><span className="block font-medium hover:text-brand">{v.product_title}</span><span className="text-xs text-ink-mute">{v.title !== 'Default' ? v.title : ''} {v.sku ?? ''}</span></span></button></Td>
                {!v.manage_inventory || v.is_made_to_order ? <Td colSpan={3} className="text-xs text-ink-mute">{v.is_made_to_order ? 'Made to order' : 'Not tracked'}</Td> : <>
                  <Td className="tabular-nums">{v.stock_on_hand}</Td><Td className="tabular-nums text-ink-mute">{v.stock_reserved || '—'}</Td>
                  <Td>{v.available <= 0 ? <Badge tone="red">{v.available}</Badge> : v.available <= v.low_stock_threshold ? <Badge tone="orange">{v.available} · low</Badge> : <span className="tabular-nums">{v.available}</span>}</Td></>}
                <Td className="tabular-nums">{taka(v.cost_price)}</Td>
                <Td className="tabular-nums">{taka(v.stock_value)}{v.uncosted_units > 0 && <span className="ml-1 text-xs text-amber-700" title="Units sold with no restock cost recorded: costed at the cost price">⚠</span>}</Td>
                <Td className="whitespace-nowrap text-right">{can('inventory:write') && v.manage_inventory && !v.is_made_to_order && <>
                  <Button size="sm" onClick={() => setRestock(v)}>Restock</Button> <Button size="sm" variant="ghost" onClick={() => setAdjust(v)}>Count / write off</Button></>}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {restock && <RestockModal v={restock} onClose={() => setRestock(null)} />}
      {adjust && <AdjustModal v={adjust} onClose={() => setAdjust(null)} />}
      {open && <VariantDrawer id={open} onClose={() => setParams({ tab: 'stock' })} />}
    </>
  );
}

function RestockModal({ v, onClose }: { v: V; onClose: () => void }) {
  const qc = useQueryClient();
  const suppliers = useQuery({ queryKey: ['suppliers'], queryFn: () => api<{ suppliers: { id: string; name: string; is_active: boolean }[] }>('/admin/suppliers') });
  const [f, setF] = useState({ quantity: '', unit_cost: String(v.cost_price || ''), freight_total: '', supplier_id: '', received_at: todayStr(), note: '', paid: true, update_cost_price: true });
  const qty = Number(f.quantity) || 0;
  const landed = qty ? (Number(f.unit_cost) * qty + Number(f.freight_total || 0)) / qty : 0;
  const m = useMutation({
    mutationFn: () => post('/admin/inventory/restock', { variant_id: v.id, quantity: qty, unit_cost: Number(f.unit_cost), freight_total: Number(f.freight_total || 0), supplier_id: f.supplier_id || null,
      received_at: f.received_at, note: f.note || null, paid: f.paid, update_cost_price: f.update_cost_price }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['inventory'] }); onClose(); },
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
      </div>
      {qty > 0 && <p className="mt-3 text-sm">Landed cost per unit: <b>{taka(Math.round(landed * 100) / 100)}</b> · total {taka(Math.round(landed * qty * 100) / 100)}</p>}
      <div className="mt-3 space-y-2">
        <Toggle checked={f.paid} onChange={(x) => setF({ ...f, paid: x })} label="Paid from the business's cash" hint="Writes the inventory purchase into the cash book" />
        <Toggle checked={f.update_cost_price} onChange={(x) => setF({ ...f, update_cost_price: x })} label="Use this as the product's cost price" />
      </div>
      <ErrorNote error={m.error} />
    </Modal>
  );
}

function AdjustModal({ v, onClose }: { v: V; onClose: () => void }) {
  const qc = useQueryClient();
  const [f, setF] = useState({ mode: 'count', counted: String(v.stock_on_hand), delta: '', reason: 'damage', note: '' });
  const m = useMutation({
    mutationFn: () => post('/admin/inventory/adjust', f.mode === 'count'
      ? { variant_id: v.id, counted: Number(f.counted), reason: 'count', note: f.note || null }
      : { variant_id: v.id, delta: -Math.abs(Number(f.delta)), reason: f.reason, note: f.note || null }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['inventory'] }); onClose(); },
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

function VariantDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const qc = useQueryClient();
  const can = useCan();
  const q = useQuery({ queryKey: ['inventory', 'variant', id], queryFn: () => api<{ variant: { product_title: string; title: string; stock_on_hand: number; stock_reserved: number; product_id: string };
    batches: { id: string; received_at: string; quantity: number; remaining?: number; landed_unit_cost: number; source: string; supplier: string | null; note: string | null; depleted_at: string | null }[];
    movements: { id: string; at: string; delta: number; reason: string; note: string | null; order_display_id: number | null }[];
    reservations: { order_id: string; display_id: number; quantity: number }[]; value: { remaining_units: number; remaining_value: number; uncosted_units: number; write_off_cost: number } }>(`/admin/inventory/variants/${id}`) });
  const removeBatch = useMutation({ mutationFn: (b: string) => del(`/admin/inventory/batches/${b}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['inventory'] }) });
  return (
    <Modal open onClose={onClose} wide title={q.data ? `${q.data.variant.product_title}${q.data.variant.title !== 'Default' ? ` · ${q.data.variant.title}` : ''}` : 'Stock'}>
      {!q.data ? <Spinner /> : <div className="space-y-4 text-sm">
        <div className="grid grid-cols-4 gap-2">
          <div><div className="text-xs text-ink-mute">On shelf</div><b>{q.data.variant.stock_on_hand}</b></div>
          <div><div className="text-xs text-ink-mute">Promised to orders</div><b>{q.data.variant.stock_reserved}</b></div>
          <div><div className="text-xs text-ink-mute">Value (FIFO)</div><b>{taka(q.data.value.remaining_value)}</b></div>
          <div><div className="text-xs text-ink-mute">Written off (at cost)</div><b>{taka(q.data.value.write_off_cost)}</b></div>
        </div>
        <ErrorNote error={removeBatch.error} />
        <div><h4 className="mb-1 font-medium">Cost layers (oldest sells first)</h4>
          <Table head={['Received', 'Qty', 'Left', 'Landed cost', 'Source', '']}>{q.data.batches.map((b) => (
            <tr key={b.id}><Td>{day(b.received_at)}</Td><Td>{b.quantity}</Td><Td>{b.remaining ?? '—'}</Td><Td>{taka(b.landed_unit_cost)}</Td><Td>{label(b.source)}{b.supplier ? ` · ${b.supplier}` : ''}</Td>
              <Td>{can('inventory:delete') && b.remaining === b.quantity && <button className="text-xs text-red-600" onClick={() => confirm('Remove this restock (entered by mistake)?') && removeBatch.mutate(b.id)}>Remove</button>}</Td></tr>))}</Table></div>
        {!!q.data.reservations.length && <div><h4 className="mb-1 font-medium">Promised to</h4>{q.data.reservations.map((r) => <Link key={r.order_id} className="mr-3 text-brand" to={`/orders/${r.order_id}`}>#{r.display_id} × {r.quantity}</Link>)}</div>}
        <div><h4 className="mb-1 font-medium">Movements</h4>
          <Table head={['When', 'Change', 'Why', '']}>{q.data.movements.map((m) => (
            <tr key={m.id}><Td>{dateTime(m.at)}</Td><Td className={m.delta < 0 ? 'text-red-600' : 'text-emerald-700'}>{m.delta > 0 ? '+' : ''}{m.delta}</Td><Td>{label(m.reason)}{m.order_display_id ? ` · #${m.order_display_id}` : ''}</Td><Td className="text-ink-mute">{m.note}</Td></tr>))}</Table></div>
      </div>}
    </Modal>
  );
}

function Suppliers() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['suppliers'], queryFn: () => api<{ suppliers: { id: string; name: string; phone: string | null; note: string | null; is_active: boolean; purchased: number }[] }>('/admin/suppliers') });
  const [edit, setEdit] = useState<{ id?: string; name: string; phone: string; note: string; is_active: boolean } | null>(null);
  const save = useMutation({ mutationFn: () => post(edit!.id ? `/admin/suppliers/${edit!.id}` : '/admin/suppliers', { ...edit, phone: edit!.phone || null, note: edit!.note || null }),
    onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['suppliers'] }); } });
  return (
    <Card title="Suppliers" padded={false} actions={<Button size="sm" onClick={() => setEdit({ name: '', phone: '', note: '', is_active: true })}>+ Add</Button>}>
      <Table head={['Name', 'Phone', 'Bought from them', '']}>{q.data?.suppliers.map((s) => (
        <tr key={s.id} className={s.is_active ? '' : 'opacity-50'}><Td>{s.name}</Td><Td>{s.phone}</Td><Td>{taka(s.purchased)}</Td>
          <Td className="text-right"><Button size="sm" variant="ghost" onClick={() => setEdit({ id: s.id, name: s.name, phone: s.phone ?? '', note: s.note ?? '', is_active: s.is_active })}>Edit</Button></Td></tr>))}</Table>
      <Modal open={!!edit} onClose={() => setEdit(null)} title="Supplier" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Save</Button>}>
        {edit && <div className="space-y-3"><Field label="Name"><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
          <Field label="Phone"><Input value={edit.phone} onChange={(e) => setEdit({ ...edit, phone: e.target.value })} /></Field>
          <Field label="Note"><Textarea value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></Field>
          <Toggle checked={edit.is_active} onChange={(v) => setEdit({ ...edit, is_active: v })} label="Active" /><ErrorNote error={save.error} /></div>}
      </Modal>
    </Card>
  );
}

function Health() {
  const q = useQuery({ queryKey: ['inventory', 'health'], queryFn: () => api<{ ok: boolean; ledger_drift: { id: string; product_title: string; title: string; stock_on_hand: number; ledger: number }[];
    reserved_drift: unknown[]; oversold: { id: string; product_title: string; title: string; stock_on_hand: number; stock_reserved: number }[]; negative: unknown[];
    low_stock: { id: string; product_title: string; title: string; available: number }[]; expired_drafts: { id: string; display_id: number }[] }>('/admin/inventory/health') });
  if (!q.data) return <Spinner />;
  const d = q.data;
  return (
    <div className="space-y-4">
      <Card>{d.ok ? <p className="text-emerald-700">✓ The shelf agrees with the books: every variant's stock equals its movement ledger, and every reservation is accounted for.</p>
        : <p className="text-red-700">⚠ Some stock figures disagree with the ledger. Count those shelves and record the count.</p>}</Card>
      {!!d.oversold.length && <Card title="Promised more than is on the shelf (backorders)">{d.oversold.map((v) => <div key={v.id} className="text-sm">{v.product_title} · {v.title}: {v.stock_reserved} promised, {v.stock_on_hand} on shelf</div>)}</Card>}
      {!!d.ledger_drift.length && <Card title="Stock differs from the ledger">{d.ledger_drift.map((v) => <div key={v.id} className="text-sm">{v.product_title} · {v.title}: {v.stock_on_hand} vs ledger {v.ledger}</div>)}</Card>}
      {!!d.expired_drafts.length && <Card title="Unpaid online orders still holding stock">{d.expired_drafts.map((o) => <Link key={o.id} to={`/orders/${o.id}`} className="mr-3 text-sm text-brand">#{o.display_id}</Link>)}<p className="mt-1 text-xs text-ink-mute">Released automatically within 5 minutes.</p></Card>}
      <Card title="Low on stock">{d.low_stock.length ? d.low_stock.map((v) => <div key={v.id} className="text-sm">{v.product_title}{v.title !== 'Default' ? ` · ${v.title}` : ''}: <b>{v.available}</b> left</div>) : <p className="text-sm text-ink-mute">Nothing low.</p>}</Card>
    </div>
  );
}
