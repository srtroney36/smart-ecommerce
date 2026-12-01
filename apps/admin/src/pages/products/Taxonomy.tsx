// Categories (nested one level), collections and brands: one simple editor for each.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Card, ErrorNote, Field, Input, Modal, PageHeader, Select, Table, Tabs, Td } from '../../components/ui.tsx';
import { api, del, post, upload } from '../../lib/api.ts';

type Kind = 'categories' | 'collections' | 'brands';
type Row = { id: string; name?: string; title?: string; handle: string; parent_id?: string | null; image_url?: string | null; logo_url?: string | null; description?: string | null; position: number; product_count: number };

export function Taxonomy() {
  const [kind, setKind] = useState<Kind>('categories');
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['taxonomy', kind], queryFn: async () => (await api<Record<Kind, Row[]>>(`/admin/${kind}`))[kind] });
  const [edit, setEdit] = useState<Partial<Row> | null>(null);
  const nameKey = kind === 'collections' ? 'title' : 'name';
  const imageKey = kind === 'brands' ? 'logo_url' : 'image_url';
  const save = useMutation({
    mutationFn: (r: Partial<Row>) => post(r.id ? `/admin/${kind}/${r.id}` : `/admin/${kind}`, {
      [nameKey]: r[nameKey], description: r.description || null, [imageKey]: r[imageKey] || null, position: Number(r.position ?? 0),
      ...(kind === 'categories' ? { parent_id: r.parent_id || null } : {}), ...(r.handle ? { handle: r.handle } : {}) }),
    onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['taxonomy'] }); },
  });
  const remove = useMutation({ mutationFn: (id: string) => del(`/admin/${kind}/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['taxonomy'] }) });
  return (
    <>
      <PageHeader title="Categories, collections & brands" back={<Link to="/products" className="text-sm text-brand">‹ Products</Link>} actions={<Button variant="primary" onClick={() => setEdit({ position: 0 })}>+ Add</Button>} />
      <Tabs value={kind} onChange={setKind} tabs={[{ value: 'categories', label: 'Categories' }, { value: 'collections', label: 'Collections' }, { value: 'brands', label: 'Brands' }]} />
      <Card padded={false} className="mt-3">
        <Table head={['', 'Name', 'URL', 'Products', '']}>
          {list.data?.map((r) => (
            <tr key={r.id}>
              <Td className="w-14">{r[imageKey] ? <img src={r[imageKey]!} alt="" className="h-9 w-9 rounded object-cover" /> : <div className="h-9 w-9 rounded bg-slate-100" />}</Td>
              <Td>{r.parent_id ? '— ' : ''}{r[nameKey]}</Td><Td className="text-ink-mute">/{r.handle}</Td><Td>{r.product_count}</Td>
              <Td className="text-right"><Button size="sm" variant="ghost" onClick={() => setEdit(r)}>Edit</Button>
                <Button size="sm" variant="ghost" className="text-red-600" onClick={() => confirm('Delete? Products keep existing.') && remove.mutate(r.id)}>Delete</Button></Td>
            </tr>
          ))}
        </Table>
      </Card>
      <Modal open={!!edit} onClose={() => setEdit(null)} title={edit?.id ? 'Edit' : 'Add'} footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" loading={save.isPending} onClick={() => edit && save.mutate(edit)}>Save</Button></>}>
        {edit && <div className="space-y-3">
          <Field label="Name"><Input value={edit[nameKey] ?? ''} onChange={(e) => setEdit({ ...edit, [nameKey]: e.target.value })} /></Field>
          {kind === 'categories' && <Field label="Inside"><Select value={edit.parent_id ?? ''} onChange={(e) => setEdit({ ...edit, parent_id: e.target.value || null })}><option value="">Top level</option>
            {list.data?.filter((c) => !c.parent_id && c.id !== edit.id).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>}
          <Field label="Description"><Input value={edit.description ?? ''} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
          <Field label={kind === 'brands' ? 'Logo' : 'Image'}><div className="flex items-center gap-2">{edit[imageKey] && <img src={edit[imageKey]!} alt="" className="h-10 w-10 rounded object-cover" />}
            <input type="file" accept="image/*" onChange={async (e) => { if (e.target.files?.length) { const [f] = await upload(e.target.files, kind === 'brands' ? 'brands' : 'content'); setEdit({ ...edit, [imageKey]: f.url }); } }} /></div></Field>
          <Field label="Order"><Input type="number" value={edit.position ?? 0} onChange={(e) => setEdit({ ...edit, position: Number(e.target.value) })} /></Field>
          <ErrorNote error={save.error} />
        </div>}
      </Modal>
    </>
  );
}
