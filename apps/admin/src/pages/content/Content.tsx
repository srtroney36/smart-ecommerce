// The website's content: homepage sections, pages (about, policies), the blog, and reviews waiting for approval.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Badge, Button, Card, Empty, ErrorNote, Field, Input, Modal, PageHeader, Select, Spinner, Table, Tabs, Td, Textarea, Toggle } from '../../components/ui.tsx';
import { api, del, post, upload } from '../../lib/api.ts';
import { day, label } from '../../lib/format.ts';

export function Content() {
  const [tab, setTab] = useState<'home' | 'pages' | 'blog' | 'reviews'>('home');
  return (
    <>
      <PageHeader title="Website" subtitle="What customers see on your storefront." />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'home', label: 'Homepage' }, { value: 'pages', label: 'Pages' }, { value: 'blog', label: 'Blog' }, { value: 'reviews', label: 'Reviews' }]} />
      <div className="mt-4">{tab === 'home' ? <Homepage /> : tab === 'pages' ? <Pages /> : tab === 'blog' ? <Blog /> : <Reviews />}</div>
    </>
  );
}

type Slide = { image_url: string; mobile_image_url?: string | null; heading?: string | null; subheading?: string | null; cta_label?: string | null; cta_link?: string | null };
type Section = { id?: string; title: string; type: string; layout: string; is_enabled: boolean; settings: Record<string, any>; slides?: Slide[] };
const TYPES = [
  { v: 'hero_carousel', t: 'Hero slider', layouts: ['full_width', 'boxed', 'split'] },
  { v: 'featured_categories', t: 'Categories', layouts: ['grid', 'circles', 'horizontal_scroll'] },
  { v: 'product_showcase', t: 'Products', layouts: ['grid_4', 'grid_2', 'carousel', 'list'] },
  { v: 'brand_showcase', t: 'Brands', layouts: ['grid', 'horizontal_scroll'] },
  { v: 'review_showcase', t: 'Customer reviews', layouts: ['grid', 'carousel'] },
  { v: 'banner', t: 'Banner', layouts: ['default'] },
  { v: 'rich_text', t: 'Text', layouts: ['default', 'centered'] },
];

function ImageInput({ value, onChange }: { value: string; onChange: (u: string) => void }) {
  return (
    <div className="flex items-center gap-2">
      {value && <img src={value} alt="" className="h-10 w-16 rounded object-cover" />}
      <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder="https://… or upload" />
      <label className="cursor-pointer whitespace-nowrap text-sm text-brand">Upload<input type="file" accept="image/*" className="hidden" onChange={async (e) => { if (e.target.files?.length) onChange((await upload(e.target.files, 'content'))[0].url); }} /></label>
    </div>
  );
}

function Homepage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['homepage'], queryFn: () => api<{ sections: (Section & { id: string; position: number })[] }>('/admin/homepage') });
  const [edit, setEdit] = useState<Section | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['homepage'] });
  const save = useMutation({
    mutationFn: async (s: Section) => {
      const r = s.id ? (await post(`/admin/homepage/sections/${s.id}`, s), { id: s.id }) : await post<{ id: string }>('/admin/homepage/sections', s);
      if (s.type === 'hero_carousel') await post(`/admin/homepage/sections/${r.id}/slides`, { slides: (s.slides ?? []).filter((x) => x.image_url) });
    },
    onSuccess: () => { setEdit(null); refresh(); },
  });
  const reorder = useMutation({ mutationFn: (ids: string[]) => post('/admin/homepage/reorder', { ids }), onSuccess: refresh });
  const toggle = useMutation({ mutationFn: (s: Section) => post(`/admin/homepage/sections/${s.id}`, { ...s, is_enabled: !s.is_enabled }), onSuccess: refresh });
  const remove = useMutation({ mutationFn: (id: string) => del(`/admin/homepage/sections/${id}`), onSuccess: refresh });
  if (!q.data) return <Spinner />;
  const list = q.data.sections;
  const move = (i: number, d: number) => { const ids = list.map((s) => s.id); [ids[i], ids[i + d]] = [ids[i + d], ids[i]]; reorder.mutate(ids); };
  return (
    <Card title="Homepage sections, top to bottom" actions={<Button size="sm" variant="primary" onClick={() => setEdit({ title: '', type: 'product_showcase', layout: 'grid_4', is_enabled: true, settings: { source: 'newest', limit: 8 }, slides: [] })}>+ Section</Button>} padded={false}>
      {!list.length ? <Empty title="No sections yet" /> : <div className="divide-y divide-line">{list.map((s, i) => (
        <div key={s.id} className="flex items-center gap-3 px-4 py-2.5">
          <div className="flex flex-col"><button disabled={i === 0} onClick={() => move(i, -1)} className="text-xs disabled:opacity-30">▲</button><button disabled={i === list.length - 1} onClick={() => move(i, 1)} className="text-xs disabled:opacity-30">▼</button></div>
          <div className="flex-1"><div className="font-medium">{s.title}</div><div className="text-xs text-ink-mute">{TYPES.find((t) => t.v === s.type)?.t} · {label(s.layout)}{s.type === 'hero_carousel' ? ` · ${s.slides?.length ?? 0} slides` : ''}</div></div>
          <Toggle checked={s.is_enabled} onChange={() => toggle.mutate(s)} />
          <Button size="sm" variant="ghost" onClick={() => setEdit(s)}>Edit</Button>
          <Button size="sm" variant="ghost" className="text-red-600" onClick={() => confirm('Remove this section?') && remove.mutate(s.id)}>✕</Button>
        </div>
      ))}</div>}
      <Modal open={!!edit} onClose={() => setEdit(null)} wide title={edit?.id ? 'Edit section' : 'New section'} footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" loading={save.isPending} onClick={() => edit && save.mutate(edit)}>Save</Button></>}>
        {edit && <SectionForm s={edit} set={setEdit} />}<ErrorNote error={save.error} />
      </Modal>
    </Card>
  );
}

function SectionForm({ s, set }: { s: Section; set: (s: Section) => void }) {
  const tax = useQuery({ queryKey: ['taxonomy-lite'], queryFn: async () => ({
    categories: (await api<{ categories: { id: string; name: string; handle: string }[] }>('/admin/categories')).categories,
    collections: (await api<{ collections: { id: string; title: string; handle: string }[] }>('/admin/collections')).collections,
    brands: (await api<{ brands: { id: string; name: string; handle: string }[] }>('/admin/brands')).brands }) });
  const st = s.settings;
  const setS = (p: Record<string, unknown>) => set({ ...s, settings: { ...st, ...p } });
  const type = TYPES.find((t) => t.v === s.type)!;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Name (for you)"><Input value={s.title} onChange={(e) => set({ ...s, title: e.target.value })} /></Field>
        <Field label="Type"><Select value={s.type} onChange={(e) => { const t = TYPES.find((x) => x.v === e.target.value)!; set({ ...s, type: t.v, layout: t.layouts[0] }); }}>{TYPES.map((t) => <option key={t.v} value={t.v}>{t.t}</option>)}</Select></Field>
        <Field label="Layout"><Select value={s.layout} onChange={(e) => set({ ...s, layout: e.target.value })}>{type.layouts.map((l) => <option key={l} value={l}>{label(l)}</option>)}</Select></Field>
      </div>
      {s.type !== 'hero_carousel' && s.type !== 'banner' && <Field label="Heading shown on the site"><Input value={st.heading ?? ''} onChange={(e) => setS({ heading: e.target.value })} /></Field>}
      {s.type === 'product_showcase' && <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Which products"><Select value={st.source ?? 'newest'} onChange={(e) => setS({ source: e.target.value, ref: '' })}>
          <option value="newest">Newest</option><option value="featured">Featured</option><option value="collection">A collection</option><option value="category">A category</option><option value="brand">A brand</option></Select></Field>
        {['collection', 'category', 'brand'].includes(st.source) && <Field label="Which one"><Select value={st.ref ?? ''} onChange={(e) => setS({ ref: e.target.value })}><option value="">Choose…</option>
          {(st.source === 'collection' ? tax.data?.collections.map((c) => [c.handle, c.title]) : st.source === 'category' ? tax.data?.categories.map((c) => [c.handle, c.name]) : tax.data?.brands.map((c) => [c.handle, c.name]))?.map(([h, n]) => <option key={h} value={h}>{n}</option>)}</Select></Field>}
        <Field label="How many"><Input type="number" min={1} max={24} value={st.limit ?? 8} onChange={(e) => setS({ limit: Number(e.target.value) })} /></Field>
        <Field label="Button text"><Input value={st.cta_label ?? ''} onChange={(e) => setS({ cta_label: e.target.value })} placeholder="View all" /></Field>
        <Field label="Button link"><Input value={st.cta_link ?? ''} onChange={(e) => setS({ cta_link: e.target.value })} placeholder="/store" /></Field>
      </div>}
      {s.type === 'featured_categories' && <Field label="Categories (none = all top-level)"><div className="flex flex-wrap gap-2">{tax.data?.categories.map((c) => (
        <label key={c.id} className="flex items-center gap-1 text-sm"><input type="checkbox" className="accent-brand" checked={(st.category_ids ?? []).includes(c.id)}
          onChange={(e) => setS({ category_ids: e.target.checked ? [...(st.category_ids ?? []), c.id] : (st.category_ids ?? []).filter((x: string) => x !== c.id) })} />{c.name}</label>))}</div></Field>}
      {s.type === 'review_showcase' && <Field label="How many reviews"><Input type="number" value={st.limit ?? 8} onChange={(e) => setS({ limit: Number(e.target.value) })} /></Field>}
      {s.type === 'banner' && <div className="space-y-3"><Field label="Image"><ImageInput value={st.image_url ?? ''} onChange={(u) => setS({ image_url: u })} /></Field>
        <Field label="Phone image (optional)"><ImageInput value={st.mobile_image_url ?? ''} onChange={(u) => setS({ mobile_image_url: u })} /></Field>
        <Field label="Link"><Input value={st.link ?? ''} onChange={(e) => setS({ link: e.target.value })} /></Field></div>}
      {s.type === 'rich_text' && <Field label="Text (Markdown)"><Textarea rows={6} value={st.markdown ?? ''} onChange={(e) => setS({ markdown: e.target.value })} /></Field>}
      {s.type === 'hero_carousel' && <div className="space-y-3">
        {(s.slides ?? []).map((sl, i) => (
          <div key={i} className="space-y-2 rounded-lg border border-line p-3">
            <div className="flex justify-between text-sm font-medium">Slide {i + 1}<button className="text-red-600" onClick={() => set({ ...s, slides: s.slides!.filter((_, j) => j !== i) })}>Remove</button></div>
            <ImageInput value={sl.image_url} onChange={(u) => set({ ...s, slides: s.slides!.map((x, j) => (j === i ? { ...x, image_url: u } : x)) })} />
            <div className="grid gap-2 sm:grid-cols-2">
              {(['heading', 'subheading', 'cta_label', 'cta_link'] as const).map((k) => <Input key={k} placeholder={label(k)} value={sl[k] ?? ''} onChange={(e) => set({ ...s, slides: s.slides!.map((x, j) => (j === i ? { ...x, [k]: e.target.value } : x)) })} />)}
            </div>
          </div>
        ))}
        <Button size="sm" onClick={() => set({ ...s, slides: [...(s.slides ?? []), { image_url: '' }] })}>+ Slide</Button>
      </div>}
    </div>
  );
}

function Pages() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['pages'], queryFn: () => api<{ pages: { id: string; slug: string; title: string; content: string; is_published: boolean; show_in_footer: boolean; position: number; seo_description: string | null }[] }>('/admin/pages') });
  const [edit, setEdit] = useState<any>(null);
  const save = useMutation({ mutationFn: (p: any) => post(p.id ? `/admin/pages/${p.id}` : '/admin/pages', p), onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['pages'] }); } });
  return (
    <Card title="Pages" padded={false} actions={<Button size="sm" variant="primary" onClick={() => setEdit({ slug: '', title: '', content: '', is_published: true, show_in_footer: true, position: 0 })}>+ Page</Button>}>
      <Table head={['Title', 'URL', 'Footer', '']}>{q.data?.pages.map((p) => (
        <tr key={p.id}><Td>{p.title} {!p.is_published && <Badge>hidden</Badge>}</Td><Td className="text-ink-mute">/pages/{p.slug}</Td><Td>{p.show_in_footer ? 'yes' : ''}</Td><Td className="text-right"><Button size="sm" variant="ghost" onClick={() => setEdit(p)}>Edit</Button></Td></tr>))}</Table>
      <Modal open={!!edit} onClose={() => setEdit(null)} wide title="Page" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate(edit)}>Save</Button>}>
        {edit && <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2"><Field label="Title"><Input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field>
            <Field label="URL" hint="lowercase-with-dashes"><Input value={edit.slug} onChange={(e) => setEdit({ ...edit, slug: e.target.value })} /></Field></div>
          <Field label="Content (Markdown)"><Textarea rows={14} value={edit.content} onChange={(e) => setEdit({ ...edit, content: e.target.value })} /></Field>
          <div className="flex gap-6"><Toggle checked={edit.is_published} onChange={(v) => setEdit({ ...edit, is_published: v })} label="Published" /><Toggle checked={edit.show_in_footer} onChange={(v) => setEdit({ ...edit, show_in_footer: v })} label="In the footer" /></div>
          <ErrorNote error={save.error} /></div>}
      </Modal>
    </Card>
  );
}

function Blog() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['blog'], queryFn: () => api<{ posts: { id: string; title: string; slug: string; status: string; published_at: string | null }[] }>('/admin/blog/posts') });
  const [edit, setEdit] = useState<any>(null);
  const open = async (id?: string) => setEdit(id ? (await api<{ post: any }>(`/admin/blog/posts/${id}`)).post : { title: '', content: '', status: 'draft', category_ids: [] });
  const save = useMutation({ mutationFn: (p: any) => post(p.id ? `/admin/blog/posts/${p.id}` : '/admin/blog/posts', { ...p, published_at: p.published_at || null }),
    onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['blog'] }); } });
  return (
    <Card title="Blog posts" padded={false} actions={<Button size="sm" variant="primary" onClick={() => open()}>+ Post</Button>}>
      {!q.data?.posts.length ? <Empty title="No posts yet" /> : <Table head={['Title', 'Status', 'Published', '']}>{q.data.posts.map((p) => (
        <tr key={p.id}><Td>{p.title}</Td><Td><Badge tone={p.status === 'published' ? 'green' : 'grey'}>{p.status}</Badge></Td><Td>{day(p.published_at)}</Td><Td className="text-right"><Button size="sm" variant="ghost" onClick={() => open(p.id)}>Edit</Button></Td></tr>))}</Table>}
      <Modal open={!!edit} onClose={() => setEdit(null)} wide title="Post" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate(edit)}>Save</Button>}>
        {edit && <div className="space-y-3">
          <Field label="Title"><Input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field>
          <Field label="Cover image"><ImageInput value={edit.cover_image ?? ''} onChange={(u) => setEdit({ ...edit, cover_image: u })} /></Field>
          <Field label="Excerpt"><Input value={edit.excerpt ?? ''} onChange={(e) => setEdit({ ...edit, excerpt: e.target.value })} /></Field>
          <Field label="Content (Markdown)"><Textarea rows={14} value={edit.content} onChange={(e) => setEdit({ ...edit, content: e.target.value })} /></Field>
          <div className="grid gap-3 sm:grid-cols-3"><Field label="Status"><Select value={edit.status} onChange={(e) => setEdit({ ...edit, status: e.target.value })}><option value="draft">Draft</option><option value="published">Published</option></Select></Field>
            <Field label="Publish date" hint="A future date schedules it"><Input type="date" value={edit.published_at?.slice(0, 10) ?? ''} onChange={(e) => setEdit({ ...edit, published_at: e.target.value })} /></Field>
            <Field label="Author"><Input value={edit.author_name ?? ''} onChange={(e) => setEdit({ ...edit, author_name: e.target.value })} /></Field></div>
          <ErrorNote error={save.error} /></div>}
      </Modal>
    </Card>
  );
}

function Reviews() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('pending');
  const q = useQuery({ queryKey: ['reviews', status], queryFn: () => api<{ reviews: { id: string; product_title: string; author_name: string; rating: number; title: string | null; content: string; images: string[]; is_verified_buyer: boolean; status: string; created_at: string }[] }>('/admin/reviews', { query: { status } }) });
  const set = useMutation({ mutationFn: ({ id, s }: { id: string; s: string }) => post(`/admin/reviews/${id}`, { status: s }), onSuccess: () => qc.invalidateQueries({ queryKey: ['reviews'] }) });
  return (
    <Card title="Reviews" actions={<Select value={status} onChange={(e) => setStatus(e.target.value)} className="py-1"><option value="pending">Waiting</option><option value="approved">Approved</option><option value="rejected">Rejected</option></Select>}>
      {!q.data?.reviews.length ? <Empty title="Nothing here" /> : <div className="divide-y divide-line">{q.data.reviews.map((r) => (
        <div key={r.id} className="py-3 text-sm">
          <div className="flex flex-wrap items-center gap-2"><b>{r.author_name}</b><span className="text-amber-500">{'★'.repeat(r.rating)}{'☆'.repeat(5 - r.rating)}</span>{r.is_verified_buyer && <Badge tone="green">Verified buyer</Badge>}<span className="text-ink-mute">on {r.product_title} · {day(r.created_at)}</span></div>
          {r.title && <div className="font-medium">{r.title}</div>}<p>{r.content}</p>
          {!!r.images.length && <div className="mt-1 flex gap-1">{r.images.map((u) => <img key={u} src={u} alt="" className="h-14 w-14 rounded object-cover" />)}</div>}
          <div className="mt-2 flex gap-2">{r.status !== 'approved' && <Button size="sm" variant="primary" onClick={() => set.mutate({ id: r.id, s: 'approved' })}>Approve</Button>}
            {r.status !== 'rejected' && <Button size="sm" onClick={() => set.mutate({ id: r.id, s: 'rejected' })}>Reject</Button>}</div>
        </div>
      ))}</div>}
    </Card>
  );
}
