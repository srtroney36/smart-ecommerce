// Settings: every section of the one settings store, plus delivery zones, couriers, the team and roles.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Badge, Button, Card, ErrorNote, Field, Input, Modal, PageHeader, Select, Spinner, Table, Td, Textarea, Toggle, clsx } from '../../components/ui.tsx';
import { api, del, post, upload } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { ago, dateTime, label } from '../../lib/format.ts';

type Integrations = { payments: Record<string, boolean>; couriers: Record<string, boolean>; email: boolean; sms: boolean; telegram: boolean; google: boolean; meta_capi: boolean; storage: string;
  ai: { configured: boolean; provider: string }; channels: { meta: boolean; whatsapp: boolean }; webhooks: { meta: string; couriers: string | null } };
type AllSettings = { settings: Record<string, any>; integrations: Integrations };

// A field: a path inside the section ("email.enabled"), how to edit it, and an optional note.
type F = { path: string; label: string; kind?: 'text' | 'textarea' | 'number' | 'bool' | 'image' | 'select' | 'color'; options?: [string, string][]; hint?: ReactNode; needs?: keyof Integrations | string };
const get = (o: any, p: string) => p.split('.').reduce((x, k) => x?.[k], o);
const setPath = (o: any, p: string, v: unknown): any => { const [k, ...rest] = p.split('.'); return { ...o, [k]: rest.length ? setPath(o?.[k] ?? {}, rest.join('.'), v) : v }; };

const SECTIONS: { key: string; title: string; perm?: string; fields?: F[]; render?: () => ReactNode }[] = [
  { key: 'store', title: 'Store', fields: [
    { path: 'name', label: 'Store name' }, { path: 'tagline', label: 'Tagline' }, { path: 'logo_url', label: 'Logo', kind: 'image' }, { path: 'favicon_url', label: 'Favicon', kind: 'image' },
    { path: 'primary_color', label: 'Brand colour', kind: 'color' }, { path: 'announcement', label: 'Announcement bar', hint: 'A line across the top of the website. Empty hides it.' },
    { path: 'order_phone', label: '"Call to order" number' }, { path: 'hotline', label: 'Hotline' }, { path: 'whatsapp', label: 'WhatsApp number' }, { path: 'email', label: 'Email' },
    { path: 'address', label: 'Address', kind: 'textarea' }, { path: 'social.facebook', label: 'Facebook page URL' }, { path: 'social.instagram', label: 'Instagram URL' },
    { path: 'social.tiktok', label: 'TikTok URL' }, { path: 'social.youtube', label: 'YouTube URL' },
    { path: 'invoice_phone', label: 'Phone on invoices', hint: 'Blank: the hotline' }, { path: 'invoice_address', label: 'Address on invoices', kind: 'textarea' },
  ] },
  { key: 'checkout', title: 'Checkout & payments', fields: [
    { path: 'methods.cod', label: 'Cash on delivery', kind: 'bool' },
    { path: 'methods.sslcommerz', label: 'SSLCommerz (cards, bKash, Nagad, Rocket)', kind: 'bool', needs: 'payments.sslcommerz', hint: 'Needs SSLCOMMERZ_STORE_ID and SSLCOMMERZ_STORE_PASSWORD on the server' },
    { path: 'methods.bkash', label: 'bKash (direct)', kind: 'bool', needs: 'payments.bkash', hint: 'Needs the BKASH_* keys on the server' },
    { path: 'ask_email', label: 'Ask for an email at checkout', kind: 'bool' },
    { path: 'online_payment_minutes', label: 'Minutes an unpaid online order holds its stock', kind: 'number' },
    { path: 'note', label: 'Note under the order button', kind: 'textarea', hint: 'e.g. "You can open the parcel and check before paying."' },
  ] },
  { key: 'zones', title: 'Delivery charges', render: () => <Zones /> },
  { key: 'orders', title: 'Orders', fields: [
    { path: 'auto_confirm_website', label: 'Website orders skip "to confirm"', kind: 'bool', hint: 'Most shops call the customer first, so this is off by default.' },
    { path: 'packaging_cost_per_order', label: 'Packaging cost per parcel (৳)', kind: 'number', hint: 'Counted in each order\'s profit' },
  ] },
  { key: 'couriers', title: 'Couriers', render: () => <Couriers /> },
  { key: 'notifications', title: 'Notifications', fields: [
    { path: 'email.enabled', label: 'Send customer emails', kind: 'bool', needs: 'email', hint: 'Needs RESEND_API_KEY on the server' },
    { path: 'email.from_name', label: 'From name' }, { path: 'email.from_email', label: 'From address', hint: 'On a domain verified in Resend' },
    { path: 'email.order_placed', label: 'Email: order received', kind: 'bool' }, { path: 'email.order_shipped', label: 'Email: on its way', kind: 'bool' }, { path: 'email.order_cancelled', label: 'Email: cancelled', kind: 'bool' },
    { path: 'sms.enabled', label: 'Send customer SMS', kind: 'bool', needs: 'sms', hint: 'Needs SMS_API_KEY on the server' },
    { path: 'sms.api_url', label: 'SMS gateway URL', hint: 'With {api_key} {number} {sender} {message} placeholders, or a plain URL for a form POST' },
    { path: 'sms.sender_id', label: 'Sender ID' },
    { path: 'sms.order_placed', label: 'SMS: order received', kind: 'bool' }, { path: 'sms.order_confirmed', label: 'SMS: confirmed', kind: 'bool' }, { path: 'sms.order_shipped', label: 'SMS: on its way', kind: 'bool' },
    { path: 'telegram.enabled', label: 'Staff alerts on Telegram', kind: 'bool', needs: 'telegram', hint: 'Needs TELEGRAM_BOT_TOKEN on the server' },
    { path: 'telegram.chat_id', label: 'Telegram chat id' }, { path: 'telegram.new_order', label: 'Alert: new order', kind: 'bool' }, { path: 'telegram.handoff', label: 'Alert: the AI hands a chat over', kind: 'bool' },
  ] },
  { key: 'tracking', title: 'Tracking & pixels', fields: [
    { path: 'meta_pixel_id', label: 'Meta Pixel ID' }, { path: 'capi_enabled', label: 'Meta Conversions API (server-side purchases)', kind: 'bool', needs: 'meta_capi' },
    { path: 'capi_test_event_code', label: 'CAPI test event code' }, { path: 'ga4_id', label: 'Google Analytics 4 ID' }, { path: 'gtm_id', label: 'Google Tag Manager ID' }, { path: 'tiktok_pixel_id', label: 'TikTok Pixel ID' },
  ] },
  { key: 'auth', title: 'Customer sign-in', fields: [
    { path: 'password', label: 'Email / phone and password', kind: 'bool' }, { path: 'phone_otp', label: 'Phone code (SMS)', kind: 'bool', needs: 'sms' },
    { path: 'google', label: 'Google', kind: 'bool', needs: 'google', hint: 'Needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET' },
    { path: 'otp_length', label: 'Code length', kind: 'number' }, { path: 'otp_expiry_seconds', label: 'Code valid for (seconds)', kind: 'number' },
  ] },
  { key: 'storefront', title: 'Product cards', fields: [
    { path: 'card_style', label: 'Card style', kind: 'select', options: [['minimal', 'Minimal'], ['bordered', 'Bordered'], ['elevated', 'Elevated']] },
    { path: 'card_action', label: 'Card button', kind: 'select', options: [['view', 'View'], ['add_to_cart', 'Add to cart'], ['buy_now', 'Buy now']] },
    { path: 'card_fields.rating', label: 'Show rating', kind: 'bool' }, { path: 'card_fields.compare_price', label: 'Show old price', kind: 'bool' },
    { path: 'card_fields.stock_badge', label: 'Show "sold out"/"low stock" badges', kind: 'bool' }, { path: 'card_fields.brand', label: 'Show brand', kind: 'bool' },
    { path: 'grid_columns.mobile', label: 'Columns on phones', kind: 'number' }, { path: 'grid_columns.desktop', label: 'Columns on computers', kind: 'number' },
    { path: 'show_sold_out', label: 'Show sold-out products', kind: 'bool' },
  ] },
  { key: 'team', title: 'Team & roles', perm: 'team:read', render: () => <Team /> },
  { key: 'log', title: 'Error log', render: () => <ErrorLog /> },
];

export function Settings() {
  const [params, setParams] = useSearchParams();
  const can = useCan();
  const sections = SECTIONS.filter((s) => !s.perm || can(s.perm));
  const key = params.get('s') ?? 'store';
  const s = sections.find((x) => x.key === key) ?? sections[0];
  const all = useQuery({ queryKey: ['settings'], queryFn: () => api<AllSettings>('/admin/settings') });
  return (
    <>
      <PageHeader title="Settings" />
      <div className="grid gap-4 md:grid-cols-[200px_1fr]">
        <nav className="space-y-0.5">{sections.map((x) => (
          <button key={x.key} onClick={() => setParams({ s: x.key })} className={clsx('block w-full rounded-lg px-3 py-1.5 text-left text-sm', x.key === s.key ? 'bg-white font-medium shadow-sm' : 'text-ink-soft hover:bg-white/60')}>{x.title}</button>
        ))}</nav>
        <div>{s.render ? s.render() : !all.data ? <Spinner /> : <SectionForm key={s.key} section={s.key} title={s.title} fields={s.fields!} data={all.data} />}</div>
      </div>
    </>
  );
}

function SectionForm({ section, title, fields, data }: { section: string; title: string; fields: F[]; data: AllSettings }) {
  const qc = useQueryClient();
  const can = useCan();
  const [v, setV] = useState<any>(data.settings[section]);
  useEffect(() => setV(data.settings[section]), [section]);
  const save = useMutation({ mutationFn: () => post(`/admin/settings/${section}`, v), onSuccess: () => qc.invalidateQueries({ queryKey: ['settings'] }) });
  const ok = (needs?: string) => !needs || !!get(data.integrations, needs);
  return (
    <Card title={title} actions={<Button variant="primary" disabled={!can('settings:write')} loading={save.isPending} onClick={() => save.mutate()}>Save</Button>}>
      <div className="grid gap-4 sm:grid-cols-2">
        {fields.map((f) => {
          const val = get(v, f.path);
          const set = (x: unknown) => setV(setPath(v, f.path, x));
          const note = !ok(f.needs) ? <span className="text-amber-700">{f.hint ?? 'Not configured on the server'}</span> : f.hint;
          if (f.kind === 'bool') return <div key={f.path} className="sm:col-span-2"><Toggle checked={!!val} onChange={set} label={f.label} hint={note} disabled={!ok(f.needs) && !val} /></div>;
          return (
            <Field key={f.path} label={f.label} hint={note} className={f.kind === 'textarea' ? 'sm:col-span-2' : ''}>
              {f.kind === 'textarea' ? <Textarea value={val ?? ''} onChange={(e) => set(e.target.value)} />
                : f.kind === 'number' ? <Input type="number" value={val ?? 0} onChange={(e) => set(Number(e.target.value))} />
                : f.kind === 'select' ? <Select value={val} onChange={(e) => set(e.target.value)}>{f.options!.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
                : f.kind === 'color' ? <div className="flex gap-2"><input type="color" value={val || '#111827'} onChange={(e) => set(e.target.value)} className="h-9 w-12 rounded border border-line" /><Input value={val ?? ''} onChange={(e) => set(e.target.value)} /></div>
                : f.kind === 'image' ? <div className="flex items-center gap-2">{val && <img src={val} alt="" className="h-9 w-9 rounded object-contain" />}<Input value={val ?? ''} onChange={(e) => set(e.target.value)} />
                  <label className="cursor-pointer text-sm text-brand">Upload<input type="file" accept="image/*" className="hidden" onChange={async (e) => { if (e.target.files?.length) set((await upload(e.target.files, 'content'))[0].url); }} /></label></div>
                : <Input value={val ?? ''} onChange={(e) => set(e.target.value)} />}
            </Field>
          );
        })}
      </div>
      <ErrorNote error={save.error} />{save.isSuccess && <p className="mt-2 text-sm text-emerald-700">Saved.</p>}
    </Card>
  );
}

function Zones() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['zones'], queryFn: () => api<{ zones: { id: string; name: string; districts: string[]; base_fee: number; per_extra_item_fee: number; free_over: number | null; eta: string | null; position: number; is_active: boolean }[]; districts: string[] }>('/admin/shipping/zones') });
  const [edit, setEdit] = useState<any>(null);
  const save = useMutation({ mutationFn: () => post(edit.id ? `/admin/shipping/zones/${edit.id}` : '/admin/shipping/zones', { ...edit, base_fee: Number(edit.base_fee), per_extra_item_fee: Number(edit.per_extra_item_fee), free_over: edit.free_over ? Number(edit.free_over) : null }),
    onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['zones'] }); } });
  const remove = useMutation({ mutationFn: (id: string) => del(`/admin/shipping/zones/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['zones'] }) });
  return (
    <Card title="Delivery charges" padded={false} actions={<Button size="sm" onClick={() => setEdit({ name: '', districts: [], base_fee: 0, per_extra_item_fee: 0, free_over: '', eta: '', position: (q.data?.zones.length ?? 0), is_active: true })}>+ Zone</Button>}>
      <Table head={['Zone', 'Districts', 'First item', 'Each extra', 'Free over', '']}>{q.data?.zones.map((z) => (
        <tr key={z.id}><Td>{z.name}{!z.is_active && <Badge className="ml-1">off</Badge>}</Td><Td className="max-w-xs text-xs">{z.districts.length ? z.districts.join(', ') : 'Everywhere else'}</Td><Td>৳{z.base_fee}</Td><Td>৳{z.per_extra_item_fee}</Td><Td>{z.free_over ? `৳${z.free_over}` : '—'}</Td>
          <Td className="text-right"><Button size="sm" variant="ghost" onClick={() => setEdit({ ...z, free_over: z.free_over ?? '' })}>Edit</Button><Button size="sm" variant="ghost" className="text-red-600" onClick={() => confirm('Delete this zone?') && remove.mutate(z.id)}>✕</Button></Td></tr>))}</Table>
      <p className="px-4 py-2 text-xs text-ink-mute">The first zone listing a district wins; a zone with no districts covers everywhere else. Charge = first item + each extra item × the extra charge.</p>
      <Modal open={!!edit} onClose={() => setEdit(null)} wide title="Delivery zone" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Save</Button>}>
        {edit && <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Name" className="sm:col-span-3"><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
          <Field label="First item (৳)"><Input type="number" value={edit.base_fee} onChange={(e) => setEdit({ ...edit, base_fee: e.target.value })} /></Field>
          <Field label="Each extra item (৳)"><Input type="number" value={edit.per_extra_item_fee} onChange={(e) => setEdit({ ...edit, per_extra_item_fee: e.target.value })} /></Field>
          <Field label="Free over (৳)"><Input type="number" value={edit.free_over} onChange={(e) => setEdit({ ...edit, free_over: e.target.value })} /></Field>
          <Field label="Delivery time"><Input value={edit.eta ?? ''} onChange={(e) => setEdit({ ...edit, eta: e.target.value })} placeholder="1-2 days" /></Field>
          <div className="sm:col-span-3"><div className="mb-1 text-xs font-medium text-ink-soft">Districts (none = everywhere else)</div>
            <div className="grid max-h-48 grid-cols-2 gap-1 overflow-y-auto rounded-lg border border-line p-2 sm:grid-cols-4">{q.data?.districts.map((d) => (
              <label key={d} className="flex items-center gap-1 text-xs"><input type="checkbox" className="accent-brand" checked={edit.districts.includes(d)} onChange={(e) => setEdit({ ...edit, districts: e.target.checked ? [...edit.districts, d] : edit.districts.filter((x: string) => x !== d) })} />{d}</label>))}</div></div>
          <Toggle checked={edit.is_active} onChange={(v) => setEdit({ ...edit, is_active: v })} label="Active" /><div className="sm:col-span-3"><ErrorNote error={save.error} /></div></div>}
      </Modal>
    </Card>
  );
}

function Couriers() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['couriers'], queryFn: () => api<{ couriers: { id: string; name: string; configured: boolean; enabled: boolean }[] }>('/admin/couriers') });
  const s = useQuery({ queryKey: ['settings', 'couriers'], queryFn: () => api<{ couriers: { default: string; enabled: Record<string, boolean>; rates: Record<string, { inside_dhaka: number; outside_dhaka: number }>; pickup_note: string } }>('/admin/settings/couriers') });
  const [v, setV] = useState<any>(null);
  useEffect(() => { if (s.data && !v) setV(s.data.couriers); }, [s.data]);
  const save = useMutation({ mutationFn: () => post('/admin/settings/couriers', v), onSuccess: () => { qc.invalidateQueries({ queryKey: ['couriers'] }); qc.invalidateQueries({ queryKey: ['settings'] }); } });
  const sync = useMutation({ mutationFn: () => post<{ checked: number; applied: number }>('/admin/couriers/sync') });
  if (!v || !list.data) return <Spinner />;
  return (
    <Card title="Couriers" actions={<><Button size="sm" loading={sync.isPending} onClick={() => sync.mutate()}>Check parcels now</Button><Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Save</Button></>}>
      <div className="space-y-4">
        {list.data.couriers.map((c) => (
          <div key={c.id} className="grid items-end gap-3 rounded-lg border border-line p-3 sm:grid-cols-[1fr_140px_140px]">
            <Toggle checked={!!v.enabled[c.id]} disabled={!c.configured} onChange={(x) => setV({ ...v, enabled: { ...v.enabled, [c.id]: x } })} label={c.name}
              hint={c.configured ? 'API keys found on the server' : `Set the ${c.id.toUpperCase()}_* keys on the server`} />
            <Field label="Charges us, inside Dhaka"><Input type="number" value={v.rates[c.id]?.inside_dhaka ?? 0} onChange={(e) => setV({ ...v, rates: { ...v.rates, [c.id]: { ...(v.rates[c.id] ?? { outside_dhaka: 0 }), inside_dhaka: Number(e.target.value) } } })} /></Field>
            <Field label="Outside Dhaka"><Input type="number" value={v.rates[c.id]?.outside_dhaka ?? 0} onChange={(e) => setV({ ...v, rates: { ...v.rates, [c.id]: { ...(v.rates[c.id] ?? { inside_dhaka: 0 }), outside_dhaka: Number(e.target.value) } } })} /></Field>
          </div>
        ))}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Default courier for packing"><Select value={v.default} onChange={(e) => setV({ ...v, default: e.target.value })}><option value="manual">Own delivery</option>{list.data.couriers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <Field label="Note sent with every parcel"><Input value={v.pickup_note} onChange={(e) => setV({ ...v, pickup_note: e.target.value })} /></Field>
        </div>
        <p className="text-xs text-ink-mute">Parcel statuses are checked every 30 minutes: pickup marks a parcel shipped (stock leaves), delivery records the cash collected, a return flags the order.</p>
        {sync.data && <p className="text-sm">Checked {sync.data.checked} parcel(s).</p>}
        <ErrorNote error={save.error ?? sync.error} />
      </div>
    </Card>
  );
}

function Team() {
  const qc = useQueryClient();
  const can = useCan();
  const members = useQuery({ queryKey: ['team'], queryFn: () => api<{ members: { id: string; email: string; name: string; is_owner: boolean; is_active: boolean; last_login_at: string | null; roles: { id: string; name: string }[] }[] }>('/admin/team/members') });
  const roles = useQuery({ queryKey: ['roles'], queryFn: () => api<{ roles: { id: string; name: string; slug: string; description: string | null; is_system: boolean; permissions: string[]; members: number }[] }>('/admin/team/roles') });
  const catalog = useQuery({ queryKey: ['perm-catalog'], queryFn: () => api<{ resources: { key: string; label: string; actions: string[] }[] }>('/admin/team/permissions') });
  const [invite, setInvite] = useState<{ email: string; name: string; password: string; role_ids: string[] } | null>(null);
  const [role, setRole] = useState<{ id?: string; name: string; description: string; permissions: string[] } | null>(null);
  const addMember = useMutation({ mutationFn: () => post('/admin/team/members', invite), onSuccess: () => { setInvite(null); qc.invalidateQueries({ queryKey: ['team'] }); } });
  const patchMember = useMutation({ mutationFn: ({ id, b }: { id: string; b: unknown }) => post(`/admin/team/members/${id}`, b), onSuccess: () => qc.invalidateQueries({ queryKey: ['team'] }) });
  const saveRole = useMutation({ mutationFn: () => post(role!.id ? `/admin/team/roles/${role!.id}` : '/admin/team/roles', role), onSuccess: () => { setRole(null); qc.invalidateQueries({ queryKey: ['roles'] }); } });
  const w = can('team:manage');
  return (
    <div className="space-y-4">
      <Card title="Team" padded={false} actions={w && <Button size="sm" variant="primary" onClick={() => setInvite({ email: '', name: '', password: '', role_ids: [] })}>+ Add member</Button>}>
        <Table head={['Name', 'Roles', 'Last seen', '']}>{members.data?.members.map((m) => (
          <tr key={m.id} className={m.is_active ? '' : 'opacity-50'}><Td><div className="font-medium">{m.name}</div><div className="text-xs text-ink-mute">{m.email}</div></Td>
            <Td>{m.is_owner ? <Badge tone="brand">Owner</Badge> : w ? <Select className="py-1 text-xs" value={m.roles[0]?.id ?? ''} onChange={(e) => patchMember.mutate({ id: m.id, b: { role_ids: e.target.value ? [e.target.value] : [] } })}>
              <option value="">No role</option>{roles.data?.roles.filter((r) => r.slug !== 'owner').map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select> : m.roles.map((r) => r.name).join(', ')}</Td>
            <Td>{ago(m.last_login_at)}</Td>
            <Td className="text-right">{w && !m.is_owner && <Button size="sm" variant="ghost" onClick={() => patchMember.mutate({ id: m.id, b: { is_active: !m.is_active } })}>{m.is_active ? 'Deactivate' : 'Reactivate'}</Button>}</Td></tr>))}</Table>
      </Card>
      <Card title="Roles" padded={false} actions={w && <Button size="sm" onClick={() => setRole({ name: '', description: '', permissions: [] })}>+ Custom role</Button>}>
        <Table head={['Role', 'What it can do', 'Members', '']}>{roles.data?.roles.map((r) => (
          <tr key={r.id}><Td className="font-medium">{r.name}</Td><Td className="text-xs text-ink-mute">{r.description || r.permissions.join(', ')}</Td><Td>{r.members}</Td>
            <Td className="text-right">{w && !r.is_system && <Button size="sm" variant="ghost" onClick={() => setRole({ id: r.id, name: r.name, description: r.description ?? '', permissions: r.permissions })}>Edit</Button>}</Td></tr>))}</Table>
      </Card>
      <Modal open={!!invite} onClose={() => setInvite(null)} title="Add a team member" footer={<Button variant="primary" loading={addMember.isPending} onClick={() => addMember.mutate()}>Add</Button>}>
        {invite && <div className="space-y-3"><Field label="Name"><Input value={invite.name} onChange={(e) => setInvite({ ...invite, name: e.target.value })} /></Field>
          <Field label="Email"><Input value={invite.email} onChange={(e) => setInvite({ ...invite, email: e.target.value })} /></Field>
          <Field label="Temporary password" hint="Share it with them; they can change it later"><Input value={invite.password} onChange={(e) => setInvite({ ...invite, password: e.target.value })} /></Field>
          <Field label="Role"><Select value={invite.role_ids[0] ?? ''} onChange={(e) => setInvite({ ...invite, role_ids: e.target.value ? [e.target.value] : [] })}><option value="">Choose…</option>
            {roles.data?.roles.filter((r) => r.slug !== 'owner').map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field><ErrorNote error={addMember.error} /></div>}
      </Modal>
      <Modal open={!!role} onClose={() => setRole(null)} wide title="Role" footer={<Button variant="primary" loading={saveRole.isPending} onClick={() => saveRole.mutate()}>Save</Button>}>
        {role && <div className="space-y-3"><div className="grid gap-3 sm:grid-cols-2"><Field label="Name"><Input value={role.name} onChange={(e) => setRole({ ...role, name: e.target.value })} /></Field>
          <Field label="Description"><Input value={role.description} onChange={(e) => setRole({ ...role, description: e.target.value })} /></Field></div>
          <Table head={['Area', 'Access']}>{catalog.data?.resources.map((res) => (
            <tr key={res.key}><Td>{res.label}</Td><Td className="flex flex-wrap gap-2">{res.actions.map((a) => {
              const p = `${res.key}:${a}`;
              return <label key={a} className="flex items-center gap-1 text-xs"><input type="checkbox" className="accent-brand" checked={role.permissions.includes(p)}
                onChange={(e) => setRole({ ...role, permissions: e.target.checked ? [...role.permissions, p] : role.permissions.filter((x) => x !== p) })} />{label(a)}</label>;
            })}</Td></tr>))}</Table><ErrorNote error={saveRole.error} /></div>}
      </Modal>
    </div>
  );
}

function ErrorLog() {
  const q = useQuery({ queryKey: ['client-errors'], queryFn: () => api<{ errors: { id: number; message: string; path: string | null; created_at: string; seen: boolean }[] }>('/admin/client-errors') });
  return (
    <Card title="Website errors" padded={false}>
      {!q.data?.errors.length ? <p className="p-4 text-sm text-ink-mute">No errors reported by the website.</p> : <Table head={['When', 'Page', 'Error']}>{q.data.errors.map((e) => (
        <tr key={e.id}><Td>{dateTime(e.created_at)}</Td><Td className="text-xs">{e.path}</Td><Td className="text-xs">{e.message}</Td></tr>))}</Table>}
    </Card>
  );
}
