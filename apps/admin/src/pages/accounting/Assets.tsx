// Fixed assets: shelving, a camera, a laptop. Bought assets are cash out of an account; assets the business started
// with ("owned from the start") move no cash and just count toward net worth.
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, Modal, Spinner, Stat, Table, Td, Toggle } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { day, taka, todayStr } from '../../lib/format.ts';
import { AccountSelect, accountParam, useRefreshBooks } from './shared.tsx';

type Asset = { id: string; name: string; category: string; purchase_date: string; cost: number; quantity: number; is_disposed: boolean; supplier: string | null; notes: string | null; disposed_at: string | null; is_opening: boolean };

export function Assets() {
  const can = useCan();
  const refresh = useRefreshBooks();
  const q = useQuery({ queryKey: ['books', 'assets'], queryFn: () => api<{ assets: Asset[] }>('/admin/accounting/assets') });
  const [f, setF] = useState<(Partial<Asset> & { account: string }) | null>(null);
  const save = useMutation({
    mutationFn: () => post(f!.id ? `/admin/accounting/assets/${f!.id}` : '/admin/accounting/assets', { name: f!.name, category: f!.category || 'equipment', purchase_date: String(f!.purchase_date).slice(0, 10), cost: Number(f!.cost),
      quantity: f!.quantity || 1, supplier: f!.supplier || null, notes: f!.notes || null, is_disposed: !!f!.is_disposed, disposed_at: f!.disposed_at ? String(f!.disposed_at).slice(0, 10) : null,
      is_opening: !!f!.is_opening, account_id: accountParam(f!.account) ?? null }),
    onSuccess: () => { setF(null); refresh(); },
  });
  if (!q.data) return <Spinner />;
  const owned = q.data.assets.filter((a) => !a.is_disposed).reduce((s, a) => s + a.cost, 0);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2"><Stat label="Assets you own" value={taka(owned)} hint="At what they cost" /><Stat label="Items" value={q.data.assets.filter((a) => !a.is_disposed).length} /></div>
      <Card title="Fixed assets" padded={false} actions={can('accounting:write') && <Button size="sm" variant="primary" onClick={() => setF({ name: '', category: 'equipment', purchase_date: todayStr(), cost: undefined, quantity: 1, is_disposed: false, is_opening: false, account: '' })}>+ Asset</Button>}>
        {!q.data.assets.length ? <Empty title="Nothing recorded">Shelving, a camera, a laptop: things the business owns.</Empty> : <Table head={['What', 'Bought', 'Cost', '']}>{q.data.assets.map((a) => (
          <tr key={a.id} className={a.is_disposed ? 'opacity-50' : ''}><Td>{a.name} <span className="text-xs text-ink-mute">{a.category}</span>{a.is_opening && <Badge className="ml-2">from the start</Badge>}{a.is_disposed && <Badge className="ml-2">sold or scrapped</Badge>}</Td>
            <Td>{day(a.purchase_date)}</Td><Td className="tabular-nums">{taka(a.cost)}</Td><Td className="text-right">{can('accounting:write') && <Button size="sm" variant="ghost" onClick={() => setF({ ...a, account: '' })}>Edit</Button>}</Td></tr>))}</Table>}
      </Card>
      <Modal open={!!f} onClose={() => setF(null)} title="Asset" footer={<Button variant="primary" loading={save.isPending} disabled={!f?.name?.trim()} onClick={() => save.mutate()}>Save</Button>}>
        {f && <div className="grid gap-3 sm:grid-cols-2">
          <Field label="What" className="sm:col-span-2"><Input value={f.name ?? ''} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
          <Field label="Bought on"><Input type="date" value={String(f.purchase_date).slice(0, 10)} onChange={(e) => setF({ ...f, purchase_date: e.target.value })} /></Field>
          <Field label="Total cost (৳)"><Input type="number" value={f.cost ?? ''} onChange={(e) => setF({ ...f, cost: e.target.value as unknown as number })} /></Field>
          <div className="sm:col-span-2"><Toggle checked={!!f.is_opening} onChange={(v) => setF({ ...f, is_opening: v })} label="Owned from the start" hint="It was already yours when the books began, so no money is taken from an account" /></div>
          {!f.is_opening && <Field label="Paid from" className="sm:col-span-2" hint={f.id ? 'Leave as is to keep the account it was paid from' : undefined}><AccountSelect value={f.account} onChange={(v) => setF({ ...f, account: v })} /></Field>}
          <div className="sm:col-span-2"><Toggle checked={!!f.is_disposed} onChange={(v) => setF({ ...f, is_disposed: v, disposed_at: v ? todayStr() : null })} label="Sold or scrapped" /></div>
          <div className="sm:col-span-2"><ErrorNote error={save.error} /></div></div>}
      </Modal>
    </div>
  );
}
