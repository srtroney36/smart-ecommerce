// Customers: one record per person, with every order and every chat they had with the shop.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Channel, ChatStage, OrderStatus } from '../components/status.tsx';
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, PageHeader, Select, Spinner, Table, Td, Textarea, Toggle } from '../components/ui.tsx';
import { api, post } from '../lib/api.ts';
import { useCan } from '../lib/auth.tsx';
import { ago, day, taka } from '../lib/format.ts';
import { useCrumb } from '../components/TopBar.tsx';
import { CustomerAddresses, type Address, type LatestAddress } from './CustomerAddresses.tsx';

type Row = { id: string; name: string; phone: string | null; email: string | null; has_account: boolean; tags: string[]; is_blocked: boolean; order_count: number; total_spent: number; last_order_at: string | null; conversation_count: number };

export function Customers() {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('recent');
  const list = useQuery({ queryKey: ['customers', q, sort], queryFn: () => api<{ customers: Row[]; count: number }>('/admin/customers', { query: { q, sort, limit: 100 } }) });
  return (
    <>
      <PageHeader title="Customers" subtitle={list.data ? `${list.data.count} people` : undefined} />
      <div className="mb-3 flex gap-2"><Input placeholder="Search name, phone, email…" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select className="w-44" value={sort} onChange={(e) => setSort(e.target.value)}><option value="recent">Recent order</option><option value="spent">Spent most</option><option value="orders">Most orders</option><option value="name">Name</option></Select></div>
      <Card padded={false}>
        {list.isLoading ? <Spinner /> : !list.data?.customers.length ? <Empty title="No customers yet" /> : (
          <Table head={['Customer', 'Phone', 'Orders', 'Spent', 'Last order', '']}>
            {list.data.customers.map((c) => (
              <tr key={c.id} className="hover:bg-slate-50">
                <Td><Link to={`/customers/${c.id}`} className="font-medium hover:text-brand">{c.name || 'Unnamed'}</Link>{c.email && <div className="text-xs text-ink-mute">{c.email}</div>}</Td>
                <Td>{c.phone}</Td><Td>{c.order_count}</Td><Td className="tabular-nums">{taka(c.total_spent)}</Td><Td>{ago(c.last_order_at)}</Td>
                <Td className="space-x-1">{c.is_blocked && <Badge tone="red">Blocked</Badge>}{c.has_account && <Badge>Account</Badge>}{c.conversation_count > 0 && <Badge tone="blue">{c.conversation_count} chat</Badge>}{c.tags.map((t) => <Badge key={t} tone="purple">{t}</Badge>)}</Td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </>
  );
}

export function CustomerDetail() {
  const { id = '' } = useParams();
  const qc = useQueryClient();
  const can = useCan();
  const q = useQuery({ queryKey: ['customer', id], queryFn: () => api<{ customer: Row & { notes: string; blocked_reason: string | null; created_at: string; addresses: Address[] };
    orders: { id: string; display_id: number; status: string; total: number; placed_at: string; source: string }[];
    conversations: { id: string; channel: string; stage: string; last_message_at: string; last_message_preview: string }[];
    delivery_record: { orders: number; delivered: number; returned: number; cancelled: number; success_rate: number | null } | null; latest_address: LatestAddress }>(`/admin/customers/${id}`) });
  const [f, setF] = useState<{ name: string; email: string; notes: string; tags: string; is_blocked: boolean; blocked_reason: string } | null>(null);
  useCrumb(q.data ? q.data.customer.name || q.data.customer.phone || null : null);
  useEffect(() => { if (q.data && !f) { const c = q.data.customer; setF({ name: c.name, email: c.email ?? '', notes: c.notes, tags: c.tags.join(', '), is_blocked: c.is_blocked, blocked_reason: c.blocked_reason ?? '' }); } }, [q.data]);
  const save = useMutation({ mutationFn: () => post(`/admin/customers/${id}`, { name: f!.name, email: f!.email || null, notes: f!.notes, tags: f!.tags.split(',').map((t) => t.trim()).filter(Boolean),
    is_blocked: f!.is_blocked, blocked_reason: f!.blocked_reason || null }), onSuccess: () => qc.invalidateQueries({ queryKey: ['customer', id] }) });
  if (!q.data || !f) return <Spinner />;
  const { customer: c, orders, conversations, delivery_record: dr } = q.data;
  return (
    <>
      <PageHeader title={c.name || c.phone || 'Customer'} subtitle={`${c.phone ?? ''} · customer since ${day(c.created_at)}`} />
      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Card><div className="text-xs text-ink-mute">Orders</div><div className="text-xl font-semibold">{c.order_count}</div></Card>
            <Card><div className="text-xs text-ink-mute">Spent</div><div className="text-xl font-semibold">{taka(c.total_spent)}</div></Card>
            <Card><div className="text-xs text-ink-mute">Delivery success</div><div className="text-xl font-semibold">{dr?.success_rate === null || !dr ? '—' : `${dr.success_rate}%`}</div>
              {dr && <div className="text-xs text-ink-mute">{dr.delivered} delivered · {dr.returned} returned</div>}</Card>
          </div>
          <Card title="Orders" padded={false}>{!orders.length ? <Empty title="No orders" /> : <Table head={['Order', 'Status', 'Total', 'Placed', 'From']}>
            {orders.map((o) => <tr key={o.id}><Td><Link className="text-brand" to={`/orders/${o.id}`}>#{o.display_id}</Link></Td><Td><OrderStatus s={o.status} /></Td><Td>{taka(o.total)}</Td><Td>{day(o.placed_at)}</Td><Td><Channel c={o.source} /></Td></tr>)}</Table>}</Card>
          <Card title="Conversations" padded={false}>{!conversations.length ? <Empty title="No chats" /> : <div className="divide-y divide-line">
            {conversations.map((v) => <Link key={v.id} to={`/inbox/${v.id}`} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm hover:bg-slate-50">
              <span className="flex items-center gap-2"><Channel c={v.channel} /><ChatStage s={v.stage} /><span className="truncate text-ink-mute">{v.last_message_preview}</span></span><span className="text-xs text-ink-mute">{ago(v.last_message_at)}</span></Link>)}</div>}</Card>
        </div>
        <div className="space-y-4">
        <Card title="Details">
          <div className="space-y-3">
            <Field label="Name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
            <Field label="Email"><Input value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
            <Field label="Tags" hint="Comma separated: VIP, wholesale …"><Input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} /></Field>
            <Field label="Notes"><Textarea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
            <Toggle checked={f.is_blocked} onChange={(v) => setF({ ...f, is_blocked: v })} label="Block website orders" hint="For fake orders or repeated refusals" />
            {f.is_blocked && <Field label="Why"><Input value={f.blocked_reason} onChange={(e) => setF({ ...f, blocked_reason: e.target.value })} /></Field>}
            <Button variant="primary" disabled={!can('customers:write')} loading={save.isPending} onClick={() => save.mutate()}>Save</Button>
            <ErrorNote error={save.error} />
          </div>
        </Card>
        <CustomerAddresses customerId={id} name={c.name} phone={c.phone} addresses={c.addresses} latest={q.data.latest_address} canWrite={can('customers:write')} />
        </div>
      </div>
    </>
  );
}
