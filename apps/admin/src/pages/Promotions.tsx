import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, Modal, PageHeader, Select, Table, Td, Toggle } from '../components/ui.tsx';
import { api, del, post } from '../lib/api.ts';
import { useCan } from '../lib/auth.tsx';
import { day, taka } from '../lib/format.ts';

type Promo = { id?: string; code: string; description: string | null; kind: string; value: number; min_subtotal: number; max_discount: number | null; usage_limit: number | null;
  per_customer_limit: number | null; used_count?: number; starts_at: string | null; ends_at: string | null; is_active: boolean; discount_given?: number };
const blank = (): Promo => ({ code: '', description: '', kind: 'percent', value: 10, min_subtotal: 0, max_discount: null, usage_limit: null, per_customer_limit: 1, starts_at: null, ends_at: null, is_active: true });

export function Promotions() {
  const qc = useQueryClient();
  const can = useCan();
  const q = useQuery({ queryKey: ['promotions'], queryFn: () => api<{ promotions: Promo[] }>('/admin/promotions') });
  const [edit, setEdit] = useState<Promo | null>(null);
  const save = useMutation({ mutationFn: (p: Promo) => post(p.id ? `/admin/promotions/${p.id}` : '/admin/promotions', p), onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['promotions'] }); } });
  const remove = useMutation({ mutationFn: (id: string) => del(`/admin/promotions/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['promotions'] }) });
  const describe = (p: Promo) => p.kind === 'percent' ? `${p.value}% off${p.max_discount ? ` (up to ${taka(p.max_discount)})` : ''}` : p.kind === 'fixed' ? `${taka(p.value)} off` : 'Free delivery';
  return (
    <>
      <PageHeader title="Promotions" subtitle="Discount codes customers type at checkout." actions={can('promotions:write') && <Button variant="primary" onClick={() => setEdit(blank())}>+ New code</Button>} />
      <Card padded={false}>
        {!q.data?.promotions.length ? <Empty title="No codes yet" /> : (
          <Table head={['Code', 'Gives', 'Minimum', 'Used', 'Discount given', 'Runs', '']}>
            {q.data.promotions.map((p) => (
              <tr key={p.id}><Td><b>{p.code}</b> {!p.is_active && <Badge>off</Badge>}</Td><Td>{describe(p)}</Td><Td>{p.min_subtotal ? taka(p.min_subtotal) : '—'}</Td>
                <Td>{p.used_count}{p.usage_limit ? ` / ${p.usage_limit}` : ''}</Td><Td>{taka(p.discount_given)}</Td><Td className="text-xs">{p.starts_at ? day(p.starts_at) : 'now'} → {p.ends_at ? day(p.ends_at) : 'no end'}</Td>
                <Td className="text-right">{can('promotions:write') && <><Button size="sm" variant="ghost" onClick={() => setEdit({ ...p, starts_at: p.starts_at?.slice(0, 10) ?? null, ends_at: p.ends_at?.slice(0, 10) ?? null })}>Edit</Button>
                  <Button size="sm" variant="ghost" className="text-red-600" onClick={() => confirm('Delete this code?') && remove.mutate(p.id!)}>Delete</Button></>}</Td></tr>
            ))}
          </Table>
        )}
      </Card>
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Edit code' : 'New code'} footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" loading={save.isPending} onClick={() => edit && save.mutate(edit)}>Save</Button></>}>
        {edit && <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Code"><Input value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value.toUpperCase() })} /></Field>
          <Field label="Kind"><Select value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value })}><option value="percent">Percent off</option><option value="fixed">Amount off</option><option value="free_shipping">Free delivery</option></Select></Field>
          {edit.kind !== 'free_shipping' && <Field label={edit.kind === 'percent' ? 'Percent' : 'Amount (৳)'}><Input type="number" value={edit.value} onChange={(e) => setEdit({ ...edit, value: Number(e.target.value) })} /></Field>}
          {edit.kind === 'percent' && <Field label="At most (৳)"><Input type="number" value={edit.max_discount ?? ''} onChange={(e) => setEdit({ ...edit, max_discount: e.target.value ? Number(e.target.value) : null })} /></Field>}
          <Field label="Minimum order (৳)"><Input type="number" value={edit.min_subtotal} onChange={(e) => setEdit({ ...edit, min_subtotal: Number(e.target.value) })} /></Field>
          <Field label="Total uses"><Input type="number" placeholder="no limit" value={edit.usage_limit ?? ''} onChange={(e) => setEdit({ ...edit, usage_limit: e.target.value ? Number(e.target.value) : null })} /></Field>
          <Field label="Uses per customer"><Input type="number" placeholder="no limit" value={edit.per_customer_limit ?? ''} onChange={(e) => setEdit({ ...edit, per_customer_limit: e.target.value ? Number(e.target.value) : null })} /></Field>
          <Field label="Starts"><Input type="date" value={edit.starts_at ?? ''} onChange={(e) => setEdit({ ...edit, starts_at: e.target.value || null })} /></Field>
          <Field label="Ends"><Input type="date" value={edit.ends_at ?? ''} onChange={(e) => setEdit({ ...edit, ends_at: e.target.value || null })} /></Field>
          <Field label="Description" className="sm:col-span-2"><Input value={edit.description ?? ''} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
          <Toggle checked={edit.is_active} onChange={(v) => setEdit({ ...edit, is_active: v })} label="Active" />
          <div className="sm:col-span-2"><ErrorNote error={save.error} /></div>
        </div>}
      </Modal>
    </>
  );
}
