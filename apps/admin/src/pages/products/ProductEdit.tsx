// One product as one form: details, photos, options and variants (price, cost, stock), organisation, and what the
// AI sales agent should know about it.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Button, Card, ErrorNote, Field, Input, PageHeader, Select, Spinner, Textarea, Toggle } from '../../components/ui.tsx';
import { api, del, post, upload } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { useCrumb } from '../../components/TopBar.tsx';

type Variant = { id?: string; title: string; sku: string; options: Record<string, string>; price: number; compare_at_price: number | null; cost_price: number; manage_inventory: boolean;
  allow_backorder: boolean; low_stock_threshold: number; weight_grams: number | null; stock_on_hand?: number; available?: number | null; initial_stock?: number };
type Form = {
  title: string; subtitle: string; handle: string; description: string; status: string; brand_id: string; collection_id: string; category_ids: string[]; product_type: string; tags: string;
  model_number: string; is_made_to_order: boolean; is_featured: boolean; seo_title: string; seo_description: string; images: { url: string; alt?: string | null }[];
  options: { title: string; values: string[] }[]; variants: Variant[];
  ai_notes: { selling_points: string[]; for_whom: string; faqs: { q: string; a: string }[]; similar_for: string[]; notes: string };
};
const blankVariant = (): Variant => ({ title: 'Default', sku: '', options: {}, price: 0, compare_at_price: null, cost_price: 0, manage_inventory: true, allow_backorder: false, low_stock_threshold: 3, weight_grams: null, initial_stock: 0 });
const blank = (): Form => ({ title: '', subtitle: '', handle: '', description: '', status: 'draft', brand_id: '', collection_id: '', category_ids: [], product_type: '', tags: '', model_number: '',
  is_made_to_order: false, is_featured: false, seo_title: '', seo_description: '', images: [], options: [], variants: [blankVariant()],
  ai_notes: { selling_points: [], for_whom: '', faqs: [], similar_for: [], notes: '' } });

// Every combination of option values, keeping what was already entered for each.
function combine(options: Form['options'], existing: Variant[]): Variant[] {
  const valid = options.filter((o) => o.title.trim() && o.values.length);
  if (!valid.length) return existing.length === 1 && !Object.keys(existing[0].options).length ? existing : [{ ...(existing[0] ?? blankVariant()), title: 'Default', options: {}, id: existing.find((v) => !Object.keys(v.options).length)?.id }];
  let combos: Record<string, string>[] = [{}];
  for (const o of valid) combos = combos.flatMap((c) => o.values.map((v) => ({ ...c, [o.title]: v })));
  const base = existing[0] ?? blankVariant();
  return combos.map((c) => existing.find((v) => valid.every((o) => v.options[o.title] === c[o.title]))
    ?? { ...blankVariant(), price: base.price, cost_price: base.cost_price, options: c, title: Object.values(c).join(' / ') });
}

export function ProductEdit() {
  const { id = 'new' } = useParams();
  const isNew = id === 'new';
  const nav = useNavigate();
  const qc = useQueryClient();
  const can = useCan();
  const p = useQuery({ queryKey: ['product', id], queryFn: () => api<{ product: any }>(`/admin/products/${id}`), enabled: !isNew });
  const tax = useQuery({ queryKey: ['taxonomy'], queryFn: async () => ({
    categories: (await api<{ categories: { id: string; name: string; parent_id: string | null }[] }>('/admin/categories')).categories,
    collections: (await api<{ collections: { id: string; title: string }[] }>('/admin/collections')).collections,
    brands: (await api<{ brands: { id: string; name: string }[] }>('/admin/brands')).brands,
  }) });
  const [f, setF] = useState<Form | null>(isNew ? blank() : null);
  useCrumb(isNew ? null : p.data?.product?.title);
  useEffect(() => {
    if (!p.data) return;
    const x = p.data.product;
    setF({ ...blank(), ...x, subtitle: x.subtitle ?? '', product_type: x.product_type ?? '', model_number: x.model_number ?? '', seo_title: x.seo_title ?? '', seo_description: x.seo_description ?? '',
      brand_id: x.brand_id ?? '', collection_id: x.collection_id ?? '', tags: (x.tags ?? []).join(', '), category_ids: x.categories.map((c: { id: string }) => c.id),
      ai_notes: { ...blank().ai_notes, ...x.ai_notes }, variants: x.variants.map((v: Variant) => ({ ...v, sku: v.sku ?? '' })) });
  }, [p.data]);
  const save = useMutation({
    mutationFn: () => {
      const b = { ...f!, tags: f!.tags.split(',').map((t) => t.trim()).filter(Boolean), brand_id: f!.brand_id || null, collection_id: f!.collection_id || null,
        // The main photo is always the first image (the server sets the thumbnail from it).
        thumbnail: undefined, handle: f!.handle || undefined, subtitle: f!.subtitle || null, product_type: f!.product_type || null, model_number: f!.model_number || null,
        seo_title: f!.seo_title || null, seo_description: f!.seo_description || null,
        variants: f!.variants.map((v) => ({ ...v, sku: v.sku || null, manage_inventory: f!.is_made_to_order ? false : v.manage_inventory, ...(v.id ? { initial_stock: undefined } : {}) })),
        ai_notes: { ...f!.ai_notes, selling_points: f!.ai_notes.selling_points.filter(Boolean), similar_for: f!.ai_notes.similar_for.filter(Boolean), faqs: f!.ai_notes.faqs.filter((x) => x.q && x.a) } };
      return post<{ product: { id: string } }>(isNew ? '/admin/products' : `/admin/products/${id}`, b);
    },
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['products'] }); qc.invalidateQueries({ queryKey: ['product', id] }); if (isNew) nav(`/products/${r.product.id}`, { replace: true }); },
  });
  const remove = useMutation({ mutationFn: () => del(`/admin/products/${id}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ['products'] }); nav('/products'); } });
  const [uploading, setUploading] = useState(false);
  if (!f) return <Spinner />;
  const set = (patch: Partial<Form>) => setF({ ...f, ...patch });
  const setOptions = (options: Form['options']) => setF({ ...f, options, variants: combine(options, f.variants) });
  const setVar = (i: number, patch: Partial<Variant>) => set({ variants: f.variants.map((v, j) => (j === i ? { ...v, ...patch } : v)) });
  const w = can('products:write');
  return (
    <>
      <PageHeader title={isNew ? 'New product' : f.title}
        actions={<>{!isNew && can('products:delete') && <Button variant="ghost" className="text-red-600" onClick={() => confirm('Delete this product? Past orders keep it.') && remove.mutate()}>Delete</Button>}
          {!isNew && <a href={`${import.meta.env.VITE_STOREFRONT_URL ?? 'http://localhost:8000'}/products/${p.data?.product.handle}`} target="_blank" rel="noreferrer"><Button>View on site ↗</Button></a>}
          <Button variant="primary" disabled={!w} loading={save.isPending} onClick={() => save.mutate()}>Save</Button></>} />
      <ErrorNote error={save.error ?? remove.error} />
      {save.isSuccess && <p className="mb-2 text-sm text-emerald-700">Saved.</p>}
      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          <Card title="Details">
            <div className="space-y-3">
              <Field label="Title"><Input value={f.title} onChange={(e) => set({ title: e.target.value })} /></Field>
              <Field label="Subtitle"><Input value={f.subtitle} onChange={(e) => set({ subtitle: e.target.value })} /></Field>
              <Field label="Description" hint="Markdown: **bold**, - lists, blank lines between paragraphs"><Textarea rows={8} value={f.description} onChange={(e) => set({ description: e.target.value })} /></Field>
            </div>
          </Card>
          <Card title="Photos" actions={<label className="cursor-pointer text-sm text-brand">{uploading ? 'Uploading…' : '+ Upload'}<input type="file" multiple accept="image/*" className="hidden"
            onChange={async (e) => { if (!e.target.files?.length) return; setUploading(true); try { const files = await upload(e.target.files, 'products'); set({ images: [...f.images, ...files.map((x) => ({ url: x.url }))] }); } finally { setUploading(false); } }} /></label>}>
            {!f.images.length ? <p className="text-sm text-ink-mute">The first photo is the main one.</p> : (
              <div className="flex flex-wrap gap-2">{f.images.map((img, i) => (
                <div key={img.url} className="group relative">
                  <img src={img.url} alt="" className={`h-24 w-24 rounded-lg object-cover ${i === 0 ? 'ring-2 ring-brand' : ''}`} />
                  <div className="absolute inset-x-0 bottom-0 hidden justify-between bg-black/50 px-1 text-xs text-white group-hover:flex">
                    <button onClick={() => set({ images: [img, ...f.images.filter((_, j) => j !== i)] })}>Main</button><button onClick={() => set({ images: f.images.filter((_, j) => j !== i) })}>Remove</button></div>
                </div>
              ))}</div>
            )}
          </Card>
          <Card title="Options" actions={f.options.length < 3 && <Button size="sm" onClick={() => setOptions([...f.options, { title: '', values: [] }])}>+ Option (size, colour…)</Button>}>
            {!f.options.length ? <p className="text-sm text-ink-mute">One price and stock for the whole product. Add an option if it comes in sizes or colours.</p> : (
              <div className="space-y-2">{f.options.map((o, i) => (
                <div key={i} className="grid gap-2 sm:grid-cols-[160px_1fr_auto]">
                  <Input placeholder="Size" value={o.title} onChange={(e) => setOptions(f.options.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
                  <Input placeholder="S, M, L" defaultValue={o.values.join(', ')} onBlur={(e) => setOptions(f.options.map((x, j) => (j === i ? { ...x, values: [...new Set(e.target.value.split(',').map((s) => s.trim()).filter(Boolean))] } : x)))} />
                  <Button variant="ghost" onClick={() => setOptions(f.options.filter((_, j) => j !== i))}>✕</Button>
                </div>
              ))}</div>
            )}
          </Card>
          <Card title="Price, cost & stock" padded={false}>
            <div className="overflow-x-auto"><table className="w-full text-sm">
              <thead><tr className="border-b border-line text-left text-xs text-ink-mute"><th className="px-3 py-2">Variant</th><th className="px-2">Price</th><th className="px-2">Compare at</th><th className="px-2">Cost</th><th className="px-2">SKU</th><th className="px-2">Stock</th></tr></thead>
              <tbody className="divide-y divide-line">{f.variants.map((v, i) => (
                <tr key={i}>
                  <td className="px-3 py-2">{v.title}</td>
                  <td className="px-2"><Input type="number" min={0} className="w-24" value={v.price} onChange={(e) => setVar(i, { price: Number(e.target.value) })} /></td>
                  <td className="px-2"><Input type="number" min={0} className="w-24" value={v.compare_at_price ?? ''} onChange={(e) => setVar(i, { compare_at_price: e.target.value ? Number(e.target.value) : null })} /></td>
                  <td className="px-2"><Input type="number" min={0} className="w-24" value={v.cost_price} onChange={(e) => setVar(i, { cost_price: Number(e.target.value) })} title="Used for profit until restocks are recorded" /></td>
                  <td className="px-2"><Input className="w-28" value={v.sku} onChange={(e) => setVar(i, { sku: e.target.value })} /></td>
                  <td className="px-2">{f.is_made_to_order ? <span className="text-xs text-ink-mute">made to order</span> : v.id
                    ? <Link to={`/inventory?variant=${v.id}`} className="text-brand">{v.stock_on_hand} on hand</Link>
                    : <Input type="number" min={0} className="w-20" value={v.initial_stock ?? 0} onChange={(e) => setVar(i, { initial_stock: Number(e.target.value) })} title="Opening stock" />}</td>
                </tr>
              ))}</tbody>
            </table></div>
            <p className="px-3 py-2 text-xs text-ink-mute">Stock changes after creation go through Stock (restock, count, write-off), so every unit has a record and a cost.</p>
          </Card>
          <Card title="For the AI sales agent" actions={<span className="text-xs text-ink-mute">Never shown on the website</span>}>
            <div className="space-y-3">
              <Field label="Selling points" hint="One per line"><Textarea value={f.ai_notes.selling_points.join('\n')} onChange={(e) => set({ ai_notes: { ...f.ai_notes, selling_points: e.target.value.split('\n') } })} /></Field>
              <Field label="Who it suits"><Input value={f.ai_notes.for_whom} onChange={(e) => set({ ai_notes: { ...f.ai_notes, for_whom: e.target.value } })} /></Field>
              <Field label="Stands in for (other brands' items)" hint="So a customer's photo of a similar item finds this one. Comma separated."><Input value={f.ai_notes.similar_for.join(', ')} onChange={(e) => set({ ai_notes: { ...f.ai_notes, similar_for: e.target.value.split(',').map((s) => s.trim()) } })} /></Field>
              <Field label="Anything else it should know"><Textarea value={f.ai_notes.notes} onChange={(e) => set({ ai_notes: { ...f.ai_notes, notes: e.target.value } })} /></Field>
              <div className="space-y-2">{f.ai_notes.faqs.map((x, i) => (
                <div key={i} className="grid gap-2 sm:grid-cols-[1fr_2fr_auto]"><Input placeholder="Question" value={x.q} onChange={(e) => set({ ai_notes: { ...f.ai_notes, faqs: f.ai_notes.faqs.map((y, j) => (j === i ? { ...y, q: e.target.value } : y)) } })} />
                  <Input placeholder="Answer" value={x.a} onChange={(e) => set({ ai_notes: { ...f.ai_notes, faqs: f.ai_notes.faqs.map((y, j) => (j === i ? { ...y, a: e.target.value } : y)) } })} />
                  <Button variant="ghost" onClick={() => set({ ai_notes: { ...f.ai_notes, faqs: f.ai_notes.faqs.filter((_, j) => j !== i) } })}>✕</Button></div>
              ))}<Button size="sm" onClick={() => set({ ai_notes: { ...f.ai_notes, faqs: [...f.ai_notes.faqs, { q: '', a: '' }] } })}>+ Product FAQ</Button></div>
            </div>
          </Card>
        </div>
        <div className="space-y-4">
          <Card title="Status">
            <div className="space-y-3">
              <Select value={f.status} onChange={(e) => set({ status: e.target.value })}><option value="draft">Draft (hidden)</option><option value="published">Published</option><option value="archived">Archived</option></Select>
              <Toggle checked={f.is_featured} onChange={(v) => set({ is_featured: v })} label="Featured" />
              <Toggle checked={f.is_made_to_order} onChange={(v) => set({ is_made_to_order: v })} label="Made to order" hint="Orders become pre-orders: no stock, a production step and a production cost." />
            </div>
          </Card>
          <Card title="Organise">
            <div className="space-y-3">
              <Field label="Categories"><div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-line p-2">{tax.data?.categories.map((c) => (
                <label key={c.id} className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-brand" checked={f.category_ids.includes(c.id)}
                  onChange={(e) => set({ category_ids: e.target.checked ? [...f.category_ids, c.id] : f.category_ids.filter((x) => x !== c.id) })} />{c.parent_id ? '— ' : ''}{c.name}</label>))}
                {!tax.data?.categories.length && <span className="text-xs text-ink-mute">No categories yet</span>}</div></Field>
              <Field label="Collection"><Select value={f.collection_id} onChange={(e) => set({ collection_id: e.target.value })}><option value="">None</option>{tax.data?.collections.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}</Select></Field>
              <Field label="Brand"><Select value={f.brand_id} onChange={(e) => set({ brand_id: e.target.value })}><option value="">None</option>{tax.data?.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
              <Field label="Type"><Input value={f.product_type} onChange={(e) => set({ product_type: e.target.value })} /></Field>
              <Field label="Model number"><Input value={f.model_number} onChange={(e) => set({ model_number: e.target.value })} /></Field>
              <Field label="Tags" hint="Comma separated"><Input value={f.tags} onChange={(e) => set({ tags: e.target.value })} /></Field>
            </div>
          </Card>
          <Card title="Search engines">
            <div className="space-y-3">
              <Field label="URL handle"><Input value={f.handle} placeholder="from the title" onChange={(e) => set({ handle: e.target.value })} /></Field>
              <Field label="SEO title"><Input value={f.seo_title} onChange={(e) => set({ seo_title: e.target.value })} /></Field>
              <Field label="SEO description"><Textarea value={f.seo_description} onChange={(e) => set({ seo_description: e.target.value })} /></Field>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
