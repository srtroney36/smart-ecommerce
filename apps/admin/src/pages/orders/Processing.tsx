// The processing queue: every open order sits in the stage that says what to do next. Work a stage top to bottom,
// select many and act on them at once; each order still goes through the same rules as one by one.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button, Card, Empty, ErrorNote, Field, Input, Modal, PageHeader, Select, Spinner, Tabs, Textarea } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { waited } from '../../lib/format.ts';
import { OrderCardRow, PackingSlips, STAGES, type OrderCard } from './shared.tsx';

type Counts = { stages: Record<string, { count: number; on_hold: number; oldest_waiting_minutes: number | null }>; flags_open: number; follow_ups_due: number; ai_drafts: number };
type BulkResult = { ok: number; failed: number; results: { id: string; ok: boolean; message?: string }[] };

const ACTIONS: Record<string, { action: string; label: string; primary?: boolean; courier?: boolean }[]> = {
  to_confirm: [{ action: 'confirm', label: 'Confirm', primary: true }, { action: 'hold', label: 'Hold' }, { action: 'cancel', label: 'Cancel' }],
  in_production: [{ action: 'hold', label: 'Hold' }],
  to_pack: [{ action: 'pack', label: 'Pack & book courier', primary: true, courier: true }, { action: 'hold', label: 'Hold' }],
  to_ship: [{ action: 'book', label: 'Book courier', courier: true }, { action: 'ship', label: 'Mark shipped', primary: true }],
  in_transit: [{ action: 'deliver', label: 'Mark delivered', primary: true }],
  returning: [], to_collect: [], done: [],
};

export function Processing() {
  const [params, setParams] = useSearchParams();
  const stage = params.get('stage') ?? 'to_confirm';
  const qc = useQueryClient();
  const can = useCan();
  const counts = useQuery({ queryKey: ['processing'], queryFn: () => api<Counts>('/admin/orders/processing') });
  const list = useQuery({ queryKey: ['orders', 'stage', stage], queryFn: () => api<{ orders: OrderCard[]; count: number }>('/admin/orders', { query: { stage, sort: 'waiting', limit: 200 } }) });
  const store = useQuery({ queryKey: ['settings'], queryFn: () => api<{ settings: { store: { name: string } & Record<string, string>; couriers: { default: string } } }>('/admin/settings'), enabled: can('settings:read') });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [courier, setCourier] = useState('');
  const [result, setResult] = useState<BulkResult | null>(null);
  const [flagOpen, setFlagOpen] = useState(false);
  const [printing, setPrinting] = useState<OrderCard[] | null>(null);
  useEffect(() => setSel(new Set()), [stage]);
  useEffect(() => { if (store.data && !courier) setCourier(store.data.settings.couriers.default); }, [store.data, courier]);
  useEffect(() => { if (printing) { const t = setTimeout(() => { window.print(); setPrinting(null); }, 50); return () => clearTimeout(t); } }, [printing]);

  const orders = list.data?.orders ?? [];
  const chosen = useMemo(() => orders.filter((o) => sel.has(o.id)), [orders, sel]);
  const bulk = useMutation({
    mutationFn: (b: Record<string, unknown>) => post<BulkResult>('/admin/orders/bulk', { ids: [...sel], ...b }),
    onSuccess: (r) => { setResult(r); setSel(new Set()); qc.invalidateQueries({ queryKey: ['orders'] }); qc.invalidateQueries({ queryKey: ['processing'] }); },
  });
  const pickList = useQuery({ queryKey: ['pick', [...sel].sort().join()], queryFn: () => api<{ items: { title: string; variant_title: string | null; sku: string | null; quantity: number; orders: number[] }[] }>('/admin/orders/pick-list', { query: { ids: [...sel] } }),
    enabled: sel.size > 0 && stage === 'to_pack' });

  return (
    <>
      <div className="print:hidden">
      <PageHeader title="Orders" subtitle="Work each stage top to bottom: the oldest waits first."
        actions={<><Link to="/orders/all"><Button>All orders</Button></Link>{can('orders:write') && <Link to="/orders/new"><Button variant="primary">+ New order</Button></Link>}</>} />
      {counts.data && (counts.data.ai_drafts > 0 || counts.data.follow_ups_due > 0) && (
        <div className="mb-3 flex flex-wrap gap-2 text-sm">
          {counts.data.ai_drafts > 0 && <Link to="/orders/all?status=draft" className="rounded-lg bg-brand-soft px-3 py-1.5 text-brand-dark">✦ {counts.data.ai_drafts} order{counts.data.ai_drafts > 1 ? 's' : ''} drafted by the AI to approve</Link>}
          {counts.data.follow_ups_due > 0 && <Link to="/orders/all?flagged=true" className="rounded-lg bg-red-50 px-3 py-1.5 text-red-700">⚑ {counts.data.follow_ups_due} follow-up{counts.data.follow_ups_due > 1 ? 's' : ''} due</Link>}
        </div>
      )}
      <Tabs value={stage} onChange={(v) => setParams({ stage: v })} tabs={STAGES.map((s) => {
        const c = counts.data?.stages[s.value];
        return { value: s.value, label: s.label, count: c?.count ?? null, hint: c?.oldest_waiting_minutes && s.value !== 'done' ? waited(c.oldest_waiting_minutes) : undefined };
      })} />
      <p className="my-2 text-xs text-ink-mute">{STAGES.find((s) => s.value === stage)?.help}</p>

      {sel.size > 0 && can('orders:write') && (
        <div className="sticky top-0 z-10 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-brand/30 bg-white p-2 shadow-sm">
          <span className="px-2 text-sm font-medium">{sel.size} selected</span>
          {ACTIONS[stage].some((a) => a.courier) && (
            <Select value={courier} onChange={(e) => setCourier(e.target.value)} className="w-40 py-1.5">
              <option value="manual">No courier (manual)</option><option value="steadfast">Steadfast</option><option value="redx">RedX</option><option value="pathao">Pathao</option>
            </Select>
          )}
          {ACTIONS[stage].map((a) => (
            <Button key={a.action} size="sm" variant={a.primary ? 'primary' : 'secondary'} loading={bulk.isPending && bulk.variables?.action === a.action}
              onClick={() => (a.action !== 'cancel' || confirm(`Cancel ${sel.size} order(s)? Their stock is released.`)) && bulk.mutate({ action: a.action, courier: a.courier ? courier : undefined })}>{a.label}</Button>
          ))}
          <Button size="sm" onClick={() => setFlagOpen(true)}>⚑ Flag</Button>
          {['to_pack', 'to_ship', 'to_confirm'].includes(stage) && <Button size="sm" onClick={() => setPrinting(chosen)}>Print packing slips</Button>}
          <Button size="sm" variant="ghost" onClick={() => setSel(new Set())}>Clear</Button>
        </div>
      )}
      {bulk.error && <ErrorNote error={bulk.error} />}
      {result && (
        <div className="mb-3 rounded-xl border border-line bg-white p-3 text-sm">
          <div className="flex justify-between"><b>{result.ok} done{result.failed ? `, ${result.failed} not done` : ''}</b><button onClick={() => setResult(null)} className="text-ink-mute">✕</button></div>
          {result.results.filter((r) => !r.ok).map((r) => <div key={r.id} className="text-red-700">#{orders.find((o) => o.id === r.id)?.display_id ?? r.id}: {r.message}</div>)}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
        <Card padded={false}>
          {list.isLoading ? <Spinner /> : !orders.length ? <Empty title="Nothing here">No orders wait in this stage.</Empty> : (
            <>
              <div className="flex items-center gap-3 border-b border-line px-4 py-2 text-xs text-ink-mute">
                <input type="checkbox" className="h-4 w-4 accent-brand" checked={sel.size === orders.length} onChange={(e) => setSel(e.target.checked ? new Set(orders.map((o) => o.id)) : new Set())} aria-label="Select all" />
                {orders.length} order{orders.length > 1 ? 's' : ''}, oldest first
              </div>
              <div className="divide-y divide-line">
                {orders.map((o) => <OrderCardRow key={o.id} o={o} selected={sel.has(o.id)} onSelect={can('orders:write') ? (v) => setSel((s) => { const n = new Set(s); if (v) n.add(o.id); else n.delete(o.id); return n; }) : undefined} />)}
              </div>
            </>
          )}
        </Card>
        {stage === 'to_pack' && (
          <Card title="Pick list" className="h-fit">
            {!sel.size ? <p className="text-sm text-ink-mute">Select orders to see what to take off the shelf.</p>
              : <ul className="space-y-1.5 text-sm">{pickList.data?.items.map((i, k) => (
                <li key={k} className="flex justify-between gap-2"><span>{i.title}{i.variant_title ? ` · ${i.variant_title}` : ''}{i.sku && <span className="block text-xs text-ink-mute">{i.sku} · #{i.orders.join(', #')}</span>}</span><b className="tabular-nums">× {i.quantity}</b></li>
              ))}</ul>}
          </Card>
        )}
      </div>
      <FlagModal open={flagOpen} onClose={() => setFlagOpen(false)} onSave={(flag) => { bulk.mutate({ action: 'flag', flag }); setFlagOpen(false); }} />
      </div>
      {printing && store.data && <PackingSlips orders={printing} store={store.data.settings.store} />}
    </>
  );
}

export function FlagModal({ open, onClose, onSave }: { open: boolean; onClose: () => void; onSave: (f: { type: string; note?: string; follow_up_on?: string }) => void }) {
  const types = useQuery({ queryKey: ['settings', 'orders'], queryFn: () => api<{ orders: { flag_types: { key: string; name: string }[] } }>('/admin/settings/orders'), enabled: open });
  const [f, setF] = useState({ type: '', note: '', follow_up_on: '' });
  return (
    <Modal open={open} onClose={onClose} title="Flag for follow-up" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!f.type}
      onClick={() => onSave({ type: f.type, note: f.note || undefined, follow_up_on: f.follow_up_on || undefined })}>Flag</Button></>}>
      <div className="space-y-3">
        <Field label="What's wrong"><Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="">Choose…</option>{types.data?.orders.flag_types.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}</Select></Field>
        <Field label="Note"><Textarea value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <Field label="Follow up on" hint="Optional: the day to come back to it"><Input type="date" value={f.follow_up_on} onChange={(e) => setF({ ...f, follow_up_on: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}
