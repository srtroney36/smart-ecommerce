// One order: everything about it and every action its state allows (the server says which: `actions`).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Channel, ParcelStatus } from '../../components/status.tsx';
import { Badge, Button, Card, ErrorNote, Field, Input, Modal, PageHeader, Select, Spinner, Textarea, Toggle, clsx } from '../../components/ui.tsx';
import { api, del, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { dateTime, label, taka } from '../../lib/format.ts';
import { FlagModal } from './Orders.tsx';
import { SettleModal, StatusLine } from './shared.tsx';
import { ResolveModal } from './OrderModals.tsx';
import { useCrumb } from '../../components/TopBar.tsx';

type Item = { id: string; title: string; variant_title: string | null; sku: string | null; thumbnail: string | null; quantity: number; unit_price: number;
  fulfilled_quantity: number; shipped_quantity: number; delivered_quantity: number; returned_quantity: number; variant_id: string | null;
  allocated: boolean; stock_on_hand: number | null; stock_reserved: number | null };
type Parcel = { id: string; status: string; courier: string; consignment_id: string | null; tracking_code: string | null; tracking_url: string | null; courier_status: string | null;
  issue: string | null; cod_amount: number | null; courier_fee: number; packed_at: string; shipped_at: string | null; delivered_at: string | null; actions: string[] };
type Detail = {
  order: Record<string, any> & { id: string; display_id: number; status: string; payment_status: string; fulfillment_status: string; payment_method: string; items: Item[]; parcels: Parcel[];
    transactions: { id: string; kind: string; amount: number; method: string; reference: string | null; note: string | null; at: string }[];
    returns: { id: string; status: string; reason: string | null; fault: string; items: { order_item_id: string; quantity: number }[]; damaged: boolean; created_at: string }[];
    flags: { id: string; type: string; note: string | null; follow_up_on: string | null; status: string; source: string; created_at: string; resolution_note: string | null }[];
    events: { id: number; kind: string; data: Record<string, any>; actor_name: string | null; at: string }[];
    conversation: { id: string; channel: string; name: string } | null };
  actions: string[]; money: { outstanding: number; refundable: number };
  economics: { revenue: number; cost_of_goods: number; courier_cost: number; return_cost: number; packaging_cost: number; profit: number; margin: number | null; delivery_margin: number; fallback_costed: boolean } | null;
  delivery_record: { orders: number; delivered: number; returned: number; cancelled: number; success_rate: number | null } | null;
};

export function OrderDetail() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const can = useCan();
  const q = useQuery({ queryKey: ['order', id], queryFn: () => api<Detail>(`/admin/orders/${id}`) });
  useCrumb(q.data ? `#${q.data.order.display_id}` : null);
  const [modal, setModal] = useState<null | 'cancel' | 'pay' | 'refund' | 'pack' | 'return' | 'edit' | 'flag' | 'hold' | 'production' | 'settle' | 'resolve'>(null);
  const sendTracking = useMutation({
    mutationFn: () => post<{ tracking: { message: string; sent: boolean } }>(`/admin/orders/${id}/send-tracking`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['order', id] }); qc.invalidateQueries({ queryKey: ['orders'] }); },
  });
  const run = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) => post<Detail>(path, body ?? {}),
    onSuccess: (d) => { qc.setQueryData(['order', id], d); qc.invalidateQueries({ queryKey: ['orders'] }); qc.invalidateQueries({ queryKey: ['processing'] }); setModal(null); },
  });
  if (!q.data) return q.error ? <ErrorNote error={q.error} /> : <Spinner />;
  const { order: o, actions, money, economics: e, delivery_record: dr } = q.data;
  // Items taken without stock behind them, and whether what's free on the shelf now covers them all.
  const free = (i: Item) => Math.max(0, (i.stock_on_hand ?? 0) - (i.stock_reserved ?? 0));
  const unallocated = (o.items as Item[]).filter((i) => !i.allocated);
  // With a courier (booked or on its way): the tracking link can be sent.
  const booked = (o.parcels as Parcel[]).some((p) => p.consignment_id && (p.status === 'packed' || p.status === 'shipped'));
  // Delivered or coming back, nothing still with the courier, not settled yet: the courier's real charge can be entered.
  const canSettle = ['delivered', 'returning'].includes(o.stage) && !o.settled_at && !(o.parcels as Parcel[]).some((p) => p.status === 'packed' || p.status === 'shipped');
  const stockIn = unallocated.every((i) => i.stock_on_hand === null || free(i) >= i.quantity);
  const has = (a: string) => actions.includes(a) && can('orders:write');
  const act = (path: string, body?: unknown) => run.mutate({ path, body });
  return (
    <>
      <div className="print:hidden">
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-2">Order #{o.display_id}{o.created_via === 'ai' && <Badge tone="brand">✦ taken by the AI</Badge>}
          {o.order_type !== 'ready_stock' && <Badge tone="purple">{label(o.order_type)}{o.production_status ? `: ${label(o.production_status)}` : ''}</Badge>}
          {o.on_hold && <Badge tone="orange">On hold{o.hold_reason ? `: ${o.hold_reason}` : ''}</Badge>}</span>}
        subtitle={<span className="flex flex-wrap items-center gap-2"><StatusLine o={o as never} /><Channel c={o.source} /><span>placed {dateTime(o.placed_at ?? o.created_at)}</span></span>}
        actions={<div className="no-print flex flex-wrap gap-2">
          {has('place') && <Button variant="primary" onClick={() => act(`/admin/orders/${id}/place`, { confirm: true })}>Approve & confirm</Button>}
          {unallocated.length > 0 && ['draft', 'pending', 'confirmed'].includes(o.status) && <Button variant={stockIn ? 'primary' : 'secondary'} onClick={() => act(`/admin/orders/${id}/allocate`)}>Allocate stock</Button>}
          {has('confirm') && <Button variant={unallocated.length ? 'secondary' : 'primary'} onClick={() => act(`/admin/orders/${id}/confirm`)}>Confirm</Button>}
          {has('start_production') && <Button onClick={() => act(`/admin/orders/${id}/production`, { to: 'in_production' })}>Start production</Button>}
          {has('production_ready') && <Button variant="primary" onClick={() => setModal('production')}>Production ready</Button>}
          {has('create_parcel') && <Button variant="primary" onClick={() => setModal('pack')}>Pack</Button>}
          {o.stage === 'flagged' && can('orders:write') && <Button variant="primary" onClick={() => setModal('resolve')}>Resolve…</Button>}
          {canSettle && <Button variant="primary" onClick={() => { run.reset(); setModal('settle'); }}>Settle courier charge</Button>}
          {booked && <Button title={`SMS to ${o.customer_phone}${o.conversation ? ' and a message in the chat' : ''}`} loading={sendTracking.isPending} onClick={() => sendTracking.mutate()}>
            {o.tracking_sent_at ? 'Resend tracking link' : 'Send tracking link'}</Button>}
          {o.settled_at && <Badge tone="green">✓ Settled {dateTime(o.settled_at)}</Badge>}
          {has('complete') && <Button onClick={() => act(`/admin/orders/${id}/complete`)}>Mark completed</Button>}
          {has('hold') && <Button onClick={() => setModal('hold')}>Hold</Button>}
          {has('release_hold') && <Button onClick={() => act(`/admin/orders/${id}/hold`, { hold: false })}>Release hold</Button>}
          <Button onClick={() => window.print()}>Print invoice</Button>
          {has('cancel') && <Button variant="ghost" className="text-red-600" onClick={() => setModal('cancel')}>Cancel order</Button>}
        </div>} />
      <ErrorNote error={run.error ?? sendTracking.error} />
      {sendTracking.data && <div className={clsx('mt-2 rounded-lg px-3 py-2 text-sm', sendTracking.data.tracking.sent ? 'bg-[#EAF9D6] text-[#2F5B06]' : 'bg-amber-50 text-amber-800')}>
        Tracking link: {sendTracking.data.tracking.message.replace(/^#\d+: /, '')}</div>}
      <div className="mt-3 grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          <Card title="Items" padded={false} actions={has('edit_items') ? <span className="text-xs text-ink-mute">Items can be changed until confirmed</span> : null}>
            <div className="divide-y divide-line">
              {o.items.map((i) => (
                <div key={i.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  {i.thumbnail ? <img src={i.thumbnail} alt="" className="h-10 w-10 rounded object-cover" /> : <span className="h-10 w-10 rounded bg-slate-100" />}
                  <div className="flex-1"><div>{i.title}{i.variant_title && <span className="text-ink-mute"> · {i.variant_title}</span>}</div>
                    <div className="text-xs text-ink-mute">{i.sku ?? (i.variant_id ? '' : 'custom item')} {i.delivered_quantity ? `· ${i.delivered_quantity} delivered` : i.shipped_quantity ? `· ${i.shipped_quantity} shipped` : i.fulfilled_quantity ? `· ${i.fulfilled_quantity} packed` : ''}
                      {i.returned_quantity ? ` · ${i.returned_quantity} returned` : ''}</div>
                    {!i.allocated && <div className="mt-1"><Badge tone={free(i) >= i.quantity ? 'green' : 'orange'}>{free(i) >= i.quantity ? `Unallocated · ${free(i)} free now, allocate` : `Unallocated · ${free(i)} free, needs ${i.quantity}`}</Badge></div>}</div>
                  <div className="tabular-nums">{i.quantity} × {taka(i.unit_price)}</div>
                  <div className="w-24 text-right font-medium tabular-nums">{taka(i.quantity * i.unit_price)}</div>
                </div>
              ))}
            </div>
            <dl className="space-y-1 border-t border-line px-4 py-3 text-sm">
              <Row k="Subtotal" v={taka(o.subtotal)} /><Row k="Delivery" v={taka(o.shipping_total)} />
              {Number(o.discount_total) > 0 && <Row k={`Discount${o.promo_code ? ` (${o.promo_code})` : ''}`} v={`−${taka(o.discount_total)}`} />}
              <Row k={<b>Total</b>} v={<b>{taka(o.total)}</b>} />
              <Row k="Paid" v={taka(Number(o.paid_total) - Number(o.refunded_total))} />
              <Row k={<b>Still owed</b>} v={<b className={money.outstanding ? 'text-amber-700' : ''}>{taka(money.outstanding)}</b>} />
            </dl>
          </Card>

          <Card title="Parcels & delivery" padded={false}>
            {!o.parcels.length ? <p className="p-4 text-sm text-ink-mute">Nothing packed yet.</p> : (
              <div className="divide-y divide-line">{o.parcels.map((p) => <ParcelRow key={p.id} p={p} items={o.items} busy={run.isPending} act={act} />)}</div>
            )}
          </Card>

          <Card title="Payments" actions={<div className="no-print flex gap-2">
            {has('record_payment') && <Button size="sm" onClick={() => setModal('pay')}>Record payment</Button>}
            {actions.includes('record_refund') && can('orders:refund') && <Button size="sm" onClick={() => setModal('refund')}>Refund</Button>}
          </div>}>
            {!o.transactions.length ? <p className="text-sm text-ink-mute">{o.payment_method === 'cod' ? 'Cash on delivery: recorded automatically when the courier delivers.' : 'No payments yet.'}</p> : (
              <ul className="space-y-1.5 text-sm">{o.transactions.map((t) => (
                <li key={t.id} className="flex justify-between gap-2"><span>{t.kind === 'refund' ? '↩ Refund' : '✓ Payment'} · {t.method}{t.reference ? ` · ${t.reference}` : ''}{t.note ? <span className="text-ink-mute"> · {t.note}</span> : ''}<span className="block text-xs text-ink-mute">{dateTime(t.at)}</span></span>
                  <b className={`tabular-nums ${t.kind === 'refund' ? 'text-red-600' : ''}`}>{t.kind === 'refund' ? '−' : ''}{taka(t.amount)}</b></li>
              ))}</ul>
            )}
          </Card>

          {(has('create_return') || o.returns.length > 0) && (
            <Card title="Returns & exchanges" actions={has('create_return') ? <Button size="sm" className="no-print" onClick={() => setModal('return')}>Start a return</Button> : null}>
              {!o.returns.length ? <p className="text-sm text-ink-mute">No returns.</p> : <ul className="space-y-2 text-sm">{o.returns.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-2">
                  <span><Badge tone={r.status === 'received' ? 'green' : r.status === 'cancelled' ? 'grey' : 'orange'}>{label(r.status)}</Badge> {r.items.reduce((s, x) => s + x.quantity, 0)} unit(s) · fault: {r.fault}{r.reason ? ` · ${r.reason}` : ''}{r.damaged ? ' · damaged' : ''}</span>
                  {r.status === 'requested' && can('orders:write') && <span className="no-print flex gap-1">
                    <Button size="sm" onClick={() => act(`/admin/returns/${r.id}/receive`, { damaged: false })}>Received</Button>
                    <Button size="sm" onClick={() => act(`/admin/returns/${r.id}/receive`, { damaged: true })}>Received damaged</Button>
                    <Button size="sm" variant="ghost" onClick={() => act(`/admin/returns/${r.id}/cancel`)}>Cancel</Button></span>}
                </li>
              ))}</ul>}
              {o.replaced_by_order_id && <p className="mt-2 text-sm">Replacement: <Link className="text-brand" to={`/orders/${o.replaced_by_order_id}`}>#{o.replaced_by_display_id}</Link></p>}
            </Card>
          )}
          {o.replaces_order_id && <p className="text-sm">This order replaces <Link className="text-brand" to={`/orders/${o.replaces_order_id}`}>#{o.replaces_display_id}</Link>.</p>}

          <Timeline events={o.events} onNote={(text) => act(`/admin/orders/${id}/notes`, { text })} canWrite={can('orders:write')} />
        </div>

        <div className="space-y-4">
          <Card title="Customer" actions={has('edit_contact') ? <Button size="sm" className="no-print" onClick={() => setModal('edit')}>Edit</Button> : null}>
            <div className="space-y-1 text-sm">
              <div className="font-medium">{o.customer_id ? <Link className="text-brand" to={`/customers/${o.customer_id}`}>{o.customer_name}</Link> : o.customer_name}</div>
              <div><a href={`tel:${o.customer_phone}`} className="text-brand">{o.customer_phone}</a>
                {o.customer_alt_phone && <span className="block text-ink-mute">Alt <a href={`tel:${o.customer_alt_phone}`} className="text-brand">{o.customer_alt_phone}</a></span>}
                {o.customer_email && <span className="block text-ink-mute">{o.customer_email}</span>}</div>
              <div className="grid gap-3 pt-1 sm:grid-cols-2 lg:grid-cols-1">
                <div><div className="text-[11px] font-semibold uppercase tracking-wider text-ink-mute">Delivery</div>
                  <div className="text-ink-soft">{o.shipping_address}{o.shipping_area ? `, ${o.shipping_area}` : ''}, <b>{o.shipping_district}</b></div></div>
                <div><div className="text-[11px] font-semibold uppercase tracking-wider text-ink-mute">Billing</div>
                  {o.billing_same_as_shipping ? <div className="text-ink-mute">Same as delivery</div> : <div className="text-ink-soft">
                    {(o.billing_name || o.billing_phone) && <div className="font-medium text-ink">{[o.billing_name, o.billing_phone].filter(Boolean).join(' · ')}</div>}
                    {o.billing_address}{o.billing_area ? `, ${o.billing_area}` : ''}, <b>{o.billing_district}</b></div>}</div>
              </div>
              {o.customer_note && <div className="rounded-md bg-amber-50 p-2 text-amber-900">“{o.customer_note}”</div>}
              {o.conversation && <Link to={`/inbox/${o.conversation.id}`} className="block text-brand">Open the chat ({o.conversation.channel}) ›</Link>}
            </div>
            {dr && dr.orders > 1 && (
              <div className="mt-3 rounded-lg border border-line p-2 text-xs">
                <b>Delivery record:</b> {dr.orders} orders · {dr.delivered} delivered · {dr.returned} returned · {dr.cancelled} cancelled
                {dr.success_rate !== null && <span className={`ml-1 font-semibold ${dr.success_rate < 70 ? 'text-red-600' : 'text-emerald-700'}`}>({dr.success_rate}% success)</span>}
              </div>
            )}
          </Card>

          <Card title="Follow-ups" actions={can('orders:write') ? <Button size="sm" className="no-print" onClick={() => setModal('flag')}>⚑ Flag</Button> : null}>
            {!o.flags.length ? <p className="text-sm text-ink-mute">Nothing flagged.</p> : <ul className="space-y-2 text-sm">{o.flags.map((f) => (
              <li key={f.id} className={f.status === 'resolved' ? 'opacity-60' : ''}>
                <div className="flex items-center justify-between gap-2"><span><Badge tone={f.status === 'open' ? 'red' : 'grey'}>⚑ {label(f.type)}</Badge>{f.source !== 'staff' && <span className="ml-1 text-xs text-ink-mute">by {f.source}</span>}</span>
                  {can('orders:write') && <button className="no-print text-xs text-brand" onClick={() => act(`/admin/flags/${f.id}`, { resolve: f.status === 'open' })}>{f.status === 'open' ? 'Resolve' : 'Reopen'}</button>}</div>
                {f.note && <div className="text-ink-soft">{f.note}</div>}
                {f.follow_up_on && <div className="text-xs text-ink-mute">Follow up {f.follow_up_on}</div>}
              </li>
            ))}</ul>}
          </Card>

          {e && can('insights:read') && (
            <Card title="What this order made">
              <dl className="space-y-1 text-sm">
                <Row k="Revenue" v={taka(e.revenue)} /><Row k="Cost of goods" v={`−${taka(e.cost_of_goods)}`} /><Row k="Courier" v={`−${taka(e.courier_cost)}`} />
                {e.return_cost > 0 && <Row k="Returns" v={`−${taka(e.return_cost)}`} />}{e.packaging_cost > 0 && <Row k="Packaging" v={`−${taka(e.packaging_cost)}`} />}
                <Row k={<b>Profit</b>} v={<b className={e.profit < 0 ? 'text-red-600' : 'text-emerald-700'}>{taka(e.profit)}{e.margin !== null ? ` (${e.margin}%)` : ''}</b>} />
                <Row k="Delivery margin" v={taka(e.delivery_margin)} />
              </dl>
              {e.fallback_costed && <p className="mt-2 text-xs text-amber-700">Some units were costed at the product's cost price (no restock recorded for them).</p>}
            </Card>
          )}
          {can('orders:delete_order') && <DeleteOrder id={id} />}
        </div>
      </div>
      </div>

      <Invoice o={o} />
      <CancelModal open={modal === 'cancel'} onClose={() => setModal(null)} refundable={money.refundable} canRefund={can('orders:refund')} busy={run.isPending} error={run.error}
        onSave={(b) => act(`/admin/orders/${id}/cancel`, b)} />
      <PayModal open={modal === 'pay' || modal === 'refund'} refund={modal === 'refund'} max={modal === 'refund' ? money.refundable : money.outstanding} onClose={() => setModal(null)} busy={run.isPending} error={run.error}
        onSave={(b) => act(`/admin/orders/${id}/${modal === 'refund' ? 'refunds' : 'payments'}`, b)} />
      <PackModal open={modal === 'pack'} onClose={() => setModal(null)} busy={run.isPending} error={run.error} onSave={(b) => act(`/admin/orders/${id}/parcels`, b)} />
      <ReturnModal open={modal === 'return'} items={o.items} onClose={() => setModal(null)} busy={run.isPending} error={run.error} canRefund={can('orders:refund')}
        onSave={(b) => act(`/admin/orders/${id}/returns`, b)} />
      <EditModal open={modal === 'edit'} o={o} onClose={() => setModal(null)} busy={run.isPending} error={run.error} onSave={(b) => act(`/admin/orders/${id}/edit`, b)} />
      <SettleModal order={modal === 'settle' ? { display_id: o.display_id, parcels: o.parcels as Parcel[] } : null} onClose={() => setModal(null)}
        busy={run.isPending} error={run.error} onSettle={(fees) => act(`/admin/orders/${id}/settle`, { fees })} />
      <ResolveModal order={modal === 'resolve' ? { id: o.id, display_id: o.display_id, outstanding: money.outstanding, open_flags: o.flags.filter((f) => f.status === 'open') } : null}
        canDelete={can('orders:delete_order')} onClose={() => setModal(null)}
        onDone={(deleted) => { setModal(null); if (deleted) navigate('/orders'); else { qc.invalidateQueries({ queryKey: ['order', id] }); qc.invalidateQueries({ queryKey: ['orders'] }); } }} />
      <FlagModal open={modal === 'flag'} onClose={() => setModal(null)} onSave={(f) => act(`/admin/orders/${id}/flags`, f)} />
      <TextModal open={modal === 'hold'} title="Put on hold" fieldLabel="Why?" onClose={() => setModal(null)} onSave={(t) => act(`/admin/orders/${id}/hold`, { hold: true, reason: t || null })} />
      <TextModal open={modal === 'production'} title="Production ready" fieldLabel="What did making it cost? (৳)" number onClose={() => setModal(null)}
        onSave={(t) => act(`/admin/orders/${id}/production`, { to: 'ready', production_cost: t ? Number(t) : undefined })} />
    </>
  );
}

const Row = ({ k, v }: { k: ReactNode; v: ReactNode }) => <div className="flex justify-between gap-2"><dt>{k}</dt><dd className="tabular-nums">{v}</dd></div>;

function ParcelRow({ p, items, act, busy }: { p: Parcel; items: Item[]; act: (path: string, body?: unknown) => void; busy: boolean }) {
  const [courier, setCourier] = useState('steadfast');
  const can = useCan();
  const w = can('orders:write');
  return (
    <div className="space-y-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-2"><ParcelStatus s={p.status} /><b>{p.courier === 'manual' ? 'Own delivery' : label(p.courier)}</b>
          {p.tracking_code && (p.tracking_url ? <a href={p.tracking_url} target="_blank" rel="noreferrer" className="text-brand">{p.tracking_code} ↗</a> : <span>{p.tracking_code}</span>)}
          {p.courier_status && <span className="text-xs text-ink-mute">courier says “{p.courier_status}”</span>}</span>
        <span className="text-xs text-ink-mute">COD {taka(p.cod_amount)} · fee {taka(p.courier_fee)}</span>
      </div>
      {p.issue && <div className="rounded-md bg-red-50 px-2 py-1 text-red-700">⚠ {p.issue}</div>}
      <div className="text-xs text-ink-mute">{items.map((i) => i.title).join(', ')} · packed {dateTime(p.packed_at)}{p.shipped_at ? ` · shipped ${dateTime(p.shipped_at)}` : ''}{p.delivered_at ? ` · delivered ${dateTime(p.delivered_at)}` : ''}</div>
      {w && <div className="no-print flex flex-wrap gap-2">
        {p.status === 'packed' && !p.consignment_id && <span className="flex gap-1"><Select value={courier} onChange={(e) => setCourier(e.target.value)} className="w-32 py-1 text-xs">
          <option value="steadfast">Steadfast</option><option value="redx">RedX</option><option value="pathao">Pathao</option></Select>
          <Button size="sm" loading={busy} onClick={() => act(`/admin/parcels/${p.id}/book`, { courier })}>Book courier</Button></span>}
        {p.actions.includes('ship') && <Button size="sm" onClick={() => act(`/admin/parcels/${p.id}/ship`)}>Mark shipped</Button>}
        {p.actions.includes('deliver') && <Button size="sm" variant="primary" onClick={() => act(`/admin/parcels/${p.id}/deliver`)}>Mark delivered</Button>}
        {p.actions.includes('mark_returning') && <Button size="sm" onClick={() => { const r = prompt('Why is it coming back?'); if (r !== null) act(`/admin/parcels/${p.id}/mark_returning`, { reason: r }); }}>Returning</Button>}
        {p.actions.includes('receive_return') && <>
          <Button size="sm" variant="primary" onClick={() => act(`/admin/parcels/${p.id}/receive_return`, { then: 'cancel' })}>Received back · cancel order</Button>
          <Button size="sm" onClick={() => act(`/admin/parcels/${p.id}/receive_return`, { then: 'resend' })}>Received back · send again</Button></>}
        {p.actions.includes('cancel') && <Button size="sm" variant="ghost" onClick={() => act(`/admin/parcels/${p.id}/cancel`)}>Unpack</Button>}
      </div>}
    </div>
  );
}

function Timeline({ events, onNote, canWrite }: { events: Detail['order']['events']; onNote: (t: string) => void; canWrite: boolean }) {
  const [t, setT] = useState('');
  const say = (e: Detail['order']['events'][number]) => {
    const d = e.data;
    switch (e.kind) {
      case 'note': return d.text;
      case 'payment': return `Payment ${taka(d.amount)} by ${d.method}${d.reference ? ` (${d.reference})` : ''}`;
      case 'refund': return `Refund ${taka(d.amount)}`;
      case 'courier_booked': return `Booked with ${label(d.courier)} · ${d.tracking_code ?? d.consignment_id}`;
      case 'delivered': return `Delivered${d.cod_collected ? `, ${taka(d.cod_collected)} collected` : ''}`;
      case 'flag_added': return `Flagged: ${label(d.type)}${d.note ? `, ${d.note}` : ''}`;
      case 'cancelled': return `Cancelled${d.reason ? `: ${d.reason}` : ''}`;
      default: return label(e.kind);
    }
  };
  return (
    <Card title="Timeline">
      {canWrite && <form className="no-print mb-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (t.trim()) { onNote(t.trim()); setT(''); } }}>
        <Input value={t} onChange={(e) => setT(e.target.value)} placeholder="Add a note for the team…" /><Button>Add</Button></form>}
      <ol className="space-y-2 text-sm">
        {[...events].reverse().map((e) => (
          <li key={e.id} className="flex gap-3"><span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-slate-300" />
            <span className="flex-1"><span>{say(e)}</span><span className="block text-xs text-ink-mute">{e.actor_name ?? 'system'} · {dateTime(e.at)}</span></span></li>
        ))}
      </ol>
    </Card>
  );
}

function DeleteOrder({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const m = useMutation({ mutationFn: () => del(`/admin/orders/${id}`, { confirm: 'delete order' }), onSuccess: () => { location.href = '/orders'; } });
  return (
    <>
      <button className="no-print text-xs text-red-600" onClick={() => setOpen(true)}>Delete this order (entered by mistake)…</button>
      <Modal open={open} onClose={() => setOpen(false)} title="Delete order" footer={<><Button onClick={() => setOpen(false)}>Keep it</Button>
        <Button variant="danger" disabled={text !== 'delete order'} loading={m.isPending} onClick={() => m.mutate()}>Delete</Button></>}>
        <p className="text-sm">The order disappears from every list and report, and any stock it took goes back on the shelf. Type <b>delete order</b> to confirm.</p>
        <Input className="mt-3" value={text} onChange={(e) => setText(e.target.value)} /><ErrorNote error={m.error} />
      </Modal>
    </>
  );
}

function CancelModal({ open, onClose, onSave, refundable, canRefund, busy, error }: { open: boolean; onClose: () => void; onSave: (b: unknown) => void; refundable: number; canRefund: boolean; busy: boolean; error: unknown }) {
  const [f, setF] = useState({ reason: '', refund: '', method: 'bkash', later: false });
  return (
    <Modal open={open} onClose={onClose} title="Cancel order" footer={<><Button onClick={onClose}>Back</Button><Button variant="danger" loading={busy}
      onClick={() => onSave({ reason: f.reason || null, refund_amount: f.refund ? Number(f.refund) : undefined, refund_method: f.method, refund_later: f.later })}>Cancel order</Button></>}>
      <div className="space-y-3">
        <Field label="Reason"><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} placeholder="Customer changed their mind" /></Field>
        {refundable > 0 && <>
          <p className="rounded-md bg-amber-50 p-2 text-sm text-amber-900">This order holds {taka(refundable)}.</p>
          {canRefund && <div className="grid grid-cols-2 gap-2"><Field label="Refund now"><Input type="number" value={f.refund} onChange={(e) => setF({ ...f, refund: e.target.value })} /></Field>
            <Field label="by"><Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{['bkash', 'nagad', 'bank', 'cash'].map((m) => <option key={m}>{m}</option>)}</Select></Field></div>}
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand" checked={f.later} onChange={(e) => setF({ ...f, later: e.target.checked })} />I'll refund the rest later</label>
        </>}
        <ErrorNote error={error} />
      </div>
    </Modal>
  );
}

function PayModal({ open, onClose, onSave, max, refund, busy, error }: { open: boolean; onClose: () => void; onSave: (b: unknown) => void; max: number; refund: boolean; busy: boolean; error: unknown }) {
  const [f, setF] = useState({ amount: '', method: refund ? 'bkash' : 'bkash', reference: '', note: '' });
  return (
    <Modal open={open} onClose={onClose} title={refund ? 'Record a refund' : 'Record a payment'} footer={<><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={busy} onClick={() => onSave({ amount: Number(f.amount || max), method: f.method, reference: f.reference || null, note: f.note || null })}>Save</Button></>}>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Amount" hint={`Up to ${taka(max)}`}><Input type="number" value={f.amount} placeholder={String(max)} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label="Method"><Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{['bkash', 'nagad', 'cod', 'cash', 'bank', 'card', 'other'].map((m) => <option key={m}>{m}</option>)}</Select></Field>
        <Field label="Transaction ID" className="col-span-2"><Input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} /></Field>
        <Field label="Note" className="col-span-2"><Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div><ErrorNote error={error} />
    </Modal>
  );
}

function PackModal({ open, onClose, onSave, busy, error }: { open: boolean; onClose: () => void; onSave: (b: unknown) => void; busy: boolean; error: unknown }) {
  const settings = useQuery({ queryKey: ['settings', 'couriers'], queryFn: () => api<{ couriers: { default: string } }>('/admin/settings/couriers'), enabled: open, retry: false });
  const [courier, setCourier] = useState<string | null>(null);
  const c = courier ?? settings.data?.couriers.default ?? 'manual';
  return (
    <Modal open={open} onClose={onClose} title="Pack the order" footer={<><Button onClick={onClose}>Cancel</Button>
      <Button variant="primary" loading={busy} onClick={() => onSave({ courier: c, book: c !== 'manual' })}>{c === 'manual' ? 'Pack' : 'Pack & book'}</Button></>}>
      <Field label="Courier" hint="Booking sends the parcel to the courier now; their pickup marks it shipped automatically.">
        <Select value={c} onChange={(e) => setCourier(e.target.value)}><option value="manual">Own delivery / hand over</option><option value="steadfast">Steadfast</option><option value="redx">RedX</option><option value="pathao">Pathao</option></Select>
      </Field><ErrorNote error={error} />
    </Modal>
  );
}

function ReturnModal({ open, onClose, onSave, items, busy, error, canRefund }: { open: boolean; onClose: () => void; onSave: (b: unknown) => void; items: Item[]; busy: boolean; error: unknown; canRefund: boolean }) {
  const [qty, setQty] = useState<Record<string, number>>({});
  const [f, setF] = useState({ reason: '', fault: 'customer', receive_now: true, damaged: false, refund: '', method: 'bkash', cost: '', paid: '' });
  const lines = Object.entries(qty).filter(([, n]) => n > 0).map(([order_item_id, quantity]) => ({ order_item_id, quantity }));
  return (
    <Modal open={open} onClose={onClose} wide title="Return after delivery" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!lines.length}
      onClick={() => onSave({ items: lines, reason: f.reason || null, fault: f.fault, receive_now: f.receive_now, damaged: f.damaged, return_shipping_cost: f.cost ? Number(f.cost) : undefined,
        customer_paid: f.paid ? Number(f.paid) : undefined, refund: f.refund ? { amount: Number(f.refund), method: f.method } : null })}>Save return</Button></>}>
      <div className="space-y-3">
        {items.filter((i) => i.delivered_quantity - i.returned_quantity > 0).map((i) => (
          <div key={i.id} className="flex items-center justify-between gap-2 text-sm"><span>{i.title}{i.variant_title ? ` · ${i.variant_title}` : ''}</span>
            <Input type="number" min={0} max={i.delivered_quantity - i.returned_quantity} className="w-24" value={qty[i.id] ?? 0} onChange={(e) => setQty({ ...qty, [i.id]: Number(e.target.value) })} /></div>
        ))}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Reason"><Input value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
          <Field label="Whose fault"><Select value={f.fault} onChange={(e) => setF({ ...f, fault: e.target.value })}><option value="customer">Customer</option><option value="shop">Ours (wrong / damaged item)</option><option value="courier">Courier</option><option value="none">Nobody's</option></Select></Field>
          <Field label="Return delivery cost to us"><Input type="number" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} /></Field>
          <Field label="Customer paid toward it"><Input type="number" value={f.paid} onChange={(e) => setF({ ...f, paid: e.target.value })} /></Field>
          {canRefund && <><Field label="Refund now"><Input type="number" value={f.refund} onChange={(e) => setF({ ...f, refund: e.target.value })} /></Field>
            <Field label="by"><Select value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })}>{['bkash', 'nagad', 'bank', 'cash'].map((m) => <option key={m}>{m}</option>)}</Select></Field></>}
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand" checked={f.receive_now} onChange={(e) => setF({ ...f, receive_now: e.target.checked })} />The goods are already back</label>
        {f.receive_now && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand" checked={f.damaged} onChange={(e) => setF({ ...f, damaged: e.target.checked })} />They arrived damaged (write them off)</label>}
        <ErrorNote error={error} />
      </div>
    </Modal>
  );
}

function EditModal({ open, o, onClose, onSave, busy, error }: { open: boolean; o: Detail['order']; onClose: () => void; onSave: (b: unknown) => void; busy: boolean; error: unknown }) {
  const [alt, setAlt] = useState<string>(o.customer_alt_phone ?? '');
  const [f, setF] = useState({ customer_name: o.customer_name, customer_phone: o.customer_phone, shipping_address: o.shipping_address, shipping_area: o.shipping_area ?? '', shipping_district: o.shipping_district, customer_note: o.customer_note ?? '' });
  const billingOf = () => ({ same: !!o.billing_same_as_shipping, name: o.billing_name ?? '', phone: o.billing_phone ?? '', address: o.billing_address ?? '', area: o.billing_area ?? '', district: o.billing_district ?? '' });
  const [bill, setBill] = useState(billingOf);
  // Only send billing when it changed, so an edit to the delivery address doesn't log a billing change.
  const billingBody = () => (JSON.stringify(bill) === JSON.stringify(billingOf()) ? {}
    : { billing: bill.same ? null : { name: bill.name || null, phone: bill.phone || null, address: bill.address, area: bill.area || null, district: bill.district } });
  const districts = useQuery({ queryKey: ['districts'], queryFn: () => api<{ districts: string[] }>('/store/districts'), staleTime: Infinity, enabled: open });
  return (
    <Modal open={open} onClose={onClose} title="Edit customer & address" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} onClick={() => onSave({ ...f, shipping_area: f.shipping_area || null, customer_note: f.customer_note || null, ...billingBody(),
      ...(alt.trim() !== (o.customer_alt_phone ?? '') ? { customer_alt_phone: alt.trim() || null } : {}) })}>Save</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name"><Input value={f.customer_name} onChange={(e) => setF({ ...f, customer_name: e.target.value })} /></Field>
        <Field label="Mobile"><Input value={f.customer_phone} onChange={(e) => setF({ ...f, customer_phone: e.target.value })} /></Field>
        <Field label="Alternative number" className="sm:col-span-2"><Input value={alt} placeholder="Optional" onChange={(e) => setAlt(e.target.value)} /></Field>
        <Field label="Address" className="sm:col-span-2"><Textarea value={f.shipping_address} onChange={(e) => setF({ ...f, shipping_address: e.target.value })} /></Field>
        <Field label="Area"><Input value={f.shipping_area} onChange={(e) => setF({ ...f, shipping_area: e.target.value })} /></Field>
        <Field label="District"><Select value={f.shipping_district} onChange={(e) => setF({ ...f, shipping_district: e.target.value })}>{districts.data?.districts.map((x) => <option key={x}>{x}</option>)}</Select></Field>
        <Field label="Note" className="sm:col-span-2"><Input value={f.customer_note} onChange={(e) => setF({ ...f, customer_note: e.target.value })} /></Field>
        <div className="border-t border-line pt-3 sm:col-span-2"><Toggle checked={bill.same} onChange={(v) => setBill({ ...bill, same: v })} label="Billing address same as delivery" /></div>
        {!bill.same && <>
          <Field label="Billing name"><Input value={bill.name} placeholder={f.customer_name} onChange={(e) => setBill({ ...bill, name: e.target.value })} /></Field>
          <Field label="Billing mobile"><Input value={bill.phone} placeholder="Optional" onChange={(e) => setBill({ ...bill, phone: e.target.value })} /></Field>
          <Field label="Billing address" className="sm:col-span-2"><Textarea value={bill.address} onChange={(e) => setBill({ ...bill, address: e.target.value })} /></Field>
          <Field label="Billing area"><Input value={bill.area} onChange={(e) => setBill({ ...bill, area: e.target.value })} /></Field>
          <Field label="Billing district"><Select value={bill.district} onChange={(e) => setBill({ ...bill, district: e.target.value })}><option value="">Choose…</option>{districts.data?.districts.map((x) => <option key={x}>{x}</option>)}</Select></Field>
        </>}
      </div><ErrorNote error={error} />
    </Modal>
  );
}

function TextModal({ open, title, fieldLabel, onClose, onSave, number }: { open: boolean; title: string; fieldLabel: string; onClose: () => void; onSave: (t: string) => void; number?: boolean }) {
  const [t, setT] = useState('');
  return (
    <Modal open={open} onClose={onClose} title={title} footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" onClick={() => onSave(t)}>Save</Button></>}>
      <Field label={fieldLabel}><Input type={number ? 'number' : 'text'} value={t} onChange={(e) => setT(e.target.value)} autoFocus /></Field>
    </Modal>
  );
}

// The printable invoice (hidden on screen).
function Invoice({ o }: { o: Detail['order'] }) {
  const store = useQuery({ queryKey: ['settings', 'store'], queryFn: () => api<{ store: Record<string, string> }>('/admin/settings/store'), retry: false });
  const s = store.data?.store ?? {};
  return (
    <div className="hidden p-8 text-sm print:block">
      <div className="flex justify-between"><div><div className="text-xl font-bold">{s.name}</div><div>{s.invoice_phone || s.order_phone}</div><div>{s.invoice_email || s.email}</div><div>{s.invoice_address || s.address}</div></div>
        <div className="text-right"><div className="text-2xl font-bold">INVOICE</div><div>#{o.display_id}</div><div>{new Date(o.placed_at ?? o.created_at).toLocaleDateString('en-GB')}</div></div></div>
      <div className="mt-6 grid grid-cols-2 gap-6">
        <div><b>Bill to</b><br />{o.billing_same_as_shipping
          ? <>{o.customer_name}, {o.customer_phone}<br />{o.shipping_address}{o.shipping_area ? `, ${o.shipping_area}` : ''}, {o.shipping_district}</>
          : <>{o.billing_name || o.customer_name}{(o.billing_phone || o.customer_phone) ? `, ${o.billing_phone || o.customer_phone}` : ''}<br />{o.billing_address}{o.billing_area ? `, ${o.billing_area}` : ''}, {o.billing_district}</>}</div>
        <div><b>Ship to</b><br />{o.customer_name}, {o.customer_phone}<br />{o.shipping_address}{o.shipping_area ? `, ${o.shipping_area}` : ''}, {o.shipping_district}</div>
      </div>
      <table className="mt-6 w-full border-collapse"><thead><tr className="border-b text-left"><th className="py-1">Item</th><th>Qty</th><th className="text-right">Price</th><th className="text-right">Amount</th></tr></thead>
        <tbody>{o.items.map((i) => <tr key={i.id} className="border-b"><td className="py-1">{i.title}{i.variant_title ? ` — ${i.variant_title}` : ''}</td><td>{i.quantity}</td><td className="text-right">{taka(i.unit_price)}</td><td className="text-right">{taka(i.unit_price * i.quantity)}</td></tr>)}</tbody></table>
      <div className="ml-auto mt-4 w-64 space-y-1"><Row k="Subtotal" v={taka(o.subtotal)} /><Row k="Delivery" v={taka(o.shipping_total)} />{Number(o.discount_total) > 0 && <Row k="Discount" v={`−${taka(o.discount_total)}`} />}
        <Row k={<b>Total</b>} v={<b>{taka(o.total)}</b>} /><Row k="Paid" v={taka(Number(o.paid_total) - Number(o.refunded_total))} /><Row k={<b>Due</b>} v={<b>{taka(Math.max(0, Number(o.total) - Number(o.paid_total) + Number(o.refunded_total)))}</b>} /></div>
      <p className="mt-10 text-center text-xs">Thank you for shopping with {s.name}.</p>
    </div>
  );
}
