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
    { path: 'announcement', label: 'Announcement bar', hint: 'A line across the top of the website. Empty hides it.' },
    { path: 'order_phone', label: '"Call to order" number' }, { path: 'hotline', label: 'Hotline' }, { path: 'whatsapp', label: 'WhatsApp number' }, { path: 'email', label: 'Email' },
    { path: 'address', label: 'Address', kind: 'textarea' }, { path: 'social.facebook', label: 'Facebook page URL' }, { path: 'social.instagram', label: 'Instagram URL' },
    { path: 'social.tiktok', label: 'TikTok URL' }, { path: 'social.youtube', label: 'YouTube URL' },
    { path: 'invoice_phone', label: 'Phone on invoices', hint: 'Blank: the hotline' }, { path: 'invoice_address', label: 'Address on invoices', kind: 'textarea' },
  ] },
  { key: 'theme', title: 'Theme & colours', render: () => <ThemeEditor /> },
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
    { path: 'packaging_cost_per_order', label: 'Packaging cost per parcel (৳)', kind: 'number', hint: 'An estimate shown in each order\'s own profit. Reports count the packaging you actually buy (Accounting → Packaging)' },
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
          <button key={x.key} onClick={() => setParams({ s: x.key })} className={clsx('block w-full rounded-lg px-3 py-1.5 text-left text-sm transition-colors', x.key === s.key ? 'bg-obsidian font-medium text-white shadow-sm' : 'text-ink-soft hover:bg-slate-100')}>{x.title}</button>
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
                : f.kind === 'color' ? <div className="flex gap-2"><input type="color" value={val || '#79d601'} onChange={(e) => set(e.target.value)} className="h-9 w-12 rounded border border-line" /><Input value={val ?? ''} onChange={(e) => set(e.target.value)} /></div>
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

type ThemeData = {
  primary_color: string;
  primary_text_color: string;
  secondary_color: string;
  secondary_text_color: string;
  header_custom: boolean;
  header_bg_color: string;
  header_text_color: string;
  show_category_bar: boolean;
  category_bar_custom: boolean;
  category_bar_bg_color: string;
  category_bar_text_color: string;
  footer_custom: boolean;
  footer_bg_color: string;
  footer_text_color: string;
};

const THEME_PRESETS: { name: string; values: ThemeData }[] = [
  {
    name: 'Open Commerce (Lime & Dark)',
    values: {
      primary_color: '#79d601', primary_text_color: '#14190b',
      secondary_color: '#18181a', secondary_text_color: '#ffffff',
      header_custom: true, header_bg_color: '#18181a', header_text_color: '#ffffff',
      show_category_bar: true, category_bar_custom: true, category_bar_bg_color: '#232326', category_bar_text_color: '#e4e4e7',
      footer_custom: true, footer_bg_color: '#f2f1ec', footer_text_color: '#141513',
    },
  },
  {
    name: 'Light & Lime',
    values: {
      primary_color: '#79d601', primary_text_color: '#14190b',
      secondary_color: '#18181a', secondary_text_color: '#ffffff',
      header_custom: true, header_bg_color: '#ffffff', header_text_color: '#141513',
      show_category_bar: true, category_bar_custom: true, category_bar_bg_color: '#f2f1ec', category_bar_text_color: '#141513',
      footer_custom: true, footer_bg_color: '#18181a', footer_text_color: '#f4f4f5',
    },
  },
  {
    name: 'Classic Dark & Gold',
    values: {
      primary_color: '#f59e0b', primary_text_color: '#141513',
      secondary_color: '#111827', secondary_text_color: '#ffffff',
      header_custom: true, header_bg_color: '#ffffff', header_text_color: '#111827',
      show_category_bar: true, category_bar_custom: true, category_bar_bg_color: '#111827', category_bar_text_color: '#ffffff',
      footer_custom: true, footer_bg_color: '#111827', footer_text_color: '#e5e7eb',
    },
  },
  {
    name: 'Forest & Cream',
    values: {
      primary_color: '#15803d', primary_text_color: '#ffffff',
      secondary_color: '#14532d', secondary_text_color: '#ffffff',
      header_custom: true, header_bg_color: '#14532d', header_text_color: '#ffffff',
      show_category_bar: true, category_bar_custom: true, category_bar_bg_color: '#052e16', category_bar_text_color: '#dcfce7',
      footer_custom: true, footer_bg_color: '#f2f1ec', footer_text_color: '#14532d',
    },
  },
];

const pickerHex = (v: string, fallback: string) => (/^#[0-9a-fA-F]{6}$/.test((v ?? '').trim()) ? v.trim() : fallback);

function ColorPair({ bgLabel, bgValue, onBg, fgLabel, fgValue, onFg, disabled }: {
  bgLabel: string; bgValue: string; onBg: (v: string) => void;
  fgLabel: string; fgValue: string; onFg: (v: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className={clsx('grid gap-3 sm:grid-cols-2', disabled && 'pointer-events-none opacity-45')}>
      <Field label={bgLabel}>
        <div className="flex items-center gap-2">
          <input type="color" value={pickerHex(bgValue, '#18181a')} onChange={(e) => onBg(e.target.value)} disabled={disabled}
            className="h-9 w-12 shrink-0 cursor-pointer rounded-lg border border-line bg-white p-0.5" />
          <Input value={bgValue} onChange={(e) => onBg(e.target.value)} placeholder="#000000" disabled={disabled} />
        </div>
      </Field>
      <Field label={fgLabel}>
        <div className="flex items-center gap-2">
          <input type="color" value={pickerHex(fgValue, '#ffffff')} onChange={(e) => onFg(e.target.value)} disabled={disabled}
            className="h-9 w-12 shrink-0 cursor-pointer rounded-lg border border-line bg-white p-0.5" />
          <Input value={fgValue} onChange={(e) => onFg(e.target.value)} placeholder="#ffffff" disabled={disabled} />
        </div>
      </Field>
    </div>
  );
}

function ThemeEditor() {
  const qc = useQueryClient();
  const can = useCan();
  const q = useQuery({ queryKey: ['settings', 'theme'], queryFn: () => api<{ theme: ThemeData }>('/admin/settings/theme') });
  const [v, setV] = useState<ThemeData | null>(null);
  useEffect(() => { if (q.data && !v) setV(q.data.theme); }, [q.data]);
  const save = useMutation({
    mutationFn: async () => {
      await post('/admin/settings/theme', v);
      await post('/admin/settings/store', { primary_color: v!.primary_color }).catch(() => {});
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['settings'] });
      qc.invalidateQueries({ queryKey: ['public-theme'] });
    },
  });
  if (!v) return <Spinner />;
  const w = can('settings:write');
  const set = (patch: Partial<ThemeData>) => setV({ ...v, ...patch });

  const headerBg = v.header_custom ? v.header_bg_color : '#ffffff';
  const headerFg = v.header_custom ? v.header_text_color : '#141513';
  const catBg = v.category_bar_custom ? v.category_bar_bg_color : v.secondary_color;
  const catFg = v.category_bar_custom ? v.category_bar_text_color : v.secondary_text_color;
  const footerBg = v.footer_custom ? v.footer_bg_color : '#f2f1ec';
  const footerFg = v.footer_custom ? v.footer_text_color : '#141513';

  return (
    <div className="space-y-4">
      <Card title="Theme & colours" actions={<Button variant="primary" disabled={!w} loading={save.isPending} onClick={() => save.mutate()}>Save colours</Button>}>
        <div className="space-y-6">
          {/* Quick presets */}
          <div>
            <div className="mb-2 text-xs font-medium text-ink-soft">Quick presets</div>
            <div className="flex flex-wrap gap-2">
              {THEME_PRESETS.map((p) => (
                <button key={p.name} type="button" disabled={!w} onClick={() => setV({ ...p.values })}
                  className="inline-flex items-center gap-2 rounded-full border border-line bg-white px-3 py-1.5 text-xs font-medium text-ink transition hover:border-ink disabled:opacity-50">
                  <span className="h-3 w-3 rounded-full border border-black/10" style={{ backgroundColor: p.values.primary_color }} />
                  <span className="h-3 w-3 -ml-1 rounded-full border border-black/10" style={{ backgroundColor: p.values.header_bg_color }} />
                  {p.name}
                </button>
              ))}
            </div>
          </div>

          {/* Live preview */}
          <div>
            <div className="mb-2 text-xs font-medium text-ink-soft">Live preview</div>
            <div className="overflow-hidden rounded-xl border border-line shadow-sm">
              <div className="flex items-center justify-between px-4 py-2.5 text-xs" style={{ backgroundColor: headerBg, color: headerFg }}>
                <span className="inline-flex items-center gap-2 font-semibold">
                  <span className="flex h-5 w-5 items-center justify-center rounded text-[10px] font-extrabold" style={{ backgroundColor: v.primary_color, color: v.primary_text_color }}>S</span>
                  My Store
                </span>
                <span className="hidden rounded-full px-3 py-1 text-[11px] opacity-70 sm:inline-block" style={{ border: '1px solid currentColor' }}>Search products…</span>
                <span className="rounded-full px-2.5 py-1 text-[11px] font-semibold" style={{ backgroundColor: v.primary_color, color: v.primary_text_color }}>Shop Now</span>
              </div>
              {v.show_category_bar && (
                <div className="flex items-center gap-4 px-4 py-1.5 text-[11px] font-medium" style={{ backgroundColor: catBg, color: catFg, borderTop: '1px solid rgba(128,128,128,0.18)' }}>
                  <span className="inline-flex items-center gap-1 font-semibold"><span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: v.primary_color }} />All Products</span>
                  <span className="opacity-85">Vases & Pots</span>
                  <span className="opacity-85">Wall Decor</span>
                  <span className="opacity-85">Lighting</span>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-3 bg-[#FAF9F5] p-4">
                <div>
                  <div className="text-xs font-semibold text-[#141513]">Sample Product Card · ৳850</div>
                  <div className="text-[11px] text-[#6B6E67]">Primary & secondary button colours on your storefront</div>
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded-lg px-3 py-1.5 text-xs font-semibold" style={{ backgroundColor: v.secondary_color, color: v.secondary_text_color }}>Add to Cart</span>
                  <span className="rounded-lg px-3 py-1.5 text-xs font-semibold" style={{ backgroundColor: v.primary_color, color: v.primary_text_color }}>Buy Now</span>
                </div>
              </div>
              <div className="flex items-center justify-between px-4 py-2.5 text-[11px]" style={{ backgroundColor: footerBg, color: footerFg, borderTop: '1px solid rgba(128,128,128,0.15)' }}>
                <span className="font-medium">© My Store</span>
                <span className="opacity-75">Information · Support · Policies</span>
              </div>
            </div>
          </div>

          {/* 1. Primary & Secondary */}
          <div className="space-y-3 border-t border-line pt-4">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-mute">Primary & secondary colours</h4>
            <ColorPair
              bgLabel="Primary colour (Buy Now, Checkout, badges)" bgValue={v.primary_color} onBg={(x) => set({ primary_color: x })}
              fgLabel="Text colour on primary" fgValue={v.primary_text_color} onFg={(x) => set({ primary_text_color: x })}
            />
            <ColorPair
              bgLabel="Secondary colour (Add to Cart, dark pills, chat)" bgValue={v.secondary_color} onBg={(x) => set({ secondary_color: x })}
              fgLabel="Text colour on secondary" fgValue={v.secondary_text_color} onFg={(x) => set({ secondary_text_color: x })}
            />
          </div>

          {/* 2. Header */}
          <div className="space-y-3 border-t border-line pt-4">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-mute">Header</h4>
            <Toggle checked={v.header_custom} onChange={(x) => set({ header_custom: x })}
              label="Use custom header colour" hint="When off, uses a clean white header with dark text." />
            <ColorPair disabled={!v.header_custom}
              bgLabel="Header background colour" bgValue={v.header_bg_color} onBg={(x) => set({ header_bg_color: x })}
              fgLabel="Header text & icon colour" fgValue={v.header_text_color} onFg={(x) => set({ header_text_color: x })}
            />
          </div>

          {/* 3. Category bar */}
          <div className="space-y-3 border-t border-line pt-4">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-mute">Header category bar</h4>
            <div className="grid gap-3 sm:grid-cols-2">
              <Toggle checked={v.show_category_bar} onChange={(x) => set({ show_category_bar: x })}
                label="Show category bar under header" hint="Displays product categories across the top of the storefront." />
              <Toggle checked={v.category_bar_custom} disabled={!v.show_category_bar} onChange={(x) => set({ category_bar_custom: x })}
                label="Use custom category bar colour" hint="When off, uses your Secondary colour." />
            </div>
            <ColorPair disabled={!v.show_category_bar || !v.category_bar_custom}
              bgLabel="Category bar background colour" bgValue={v.category_bar_bg_color} onBg={(x) => set({ category_bar_bg_color: x })}
              fgLabel="Category bar text colour" fgValue={v.category_bar_text_color} onFg={(x) => set({ category_bar_text_color: x })}
            />
          </div>

          {/* 4. Footer */}
          <div className="space-y-3 border-t border-line pt-4">
            <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-mute">Footer</h4>
            <Toggle checked={v.footer_custom} onChange={(x) => set({ footer_custom: x })}
              label="Use custom footer colour" hint="When off, uses the warm cream footer with dark text." />
            <ColorPair disabled={!v.footer_custom}
              bgLabel="Footer background colour" bgValue={v.footer_bg_color} onBg={(x) => set({ footer_bg_color: x })}
              fgLabel="Footer text colour" fgValue={v.footer_text_color} onFg={(x) => set({ footer_text_color: x })}
            />
          </div>
        </div>
        <ErrorNote error={save.error} />
        {save.isSuccess && <p className="mt-3 text-sm font-medium text-brand">Theme colours saved.</p>}
      </Card>
    </div>
  );
}

function Zones() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['zones'], queryFn: () => api<{ zones: { id: string; name: string; districts: string[]; base_fee: number; per_extra_item_fee: number; free_over: number | null; eta: string | null; position: number; is_active: boolean; button_label: string }[]; districts: string[] }>('/admin/shipping/zones') });
  const [edit, setEdit] = useState<any>(null);
  const save = useMutation({ mutationFn: () => post(edit.id ? `/admin/shipping/zones/${edit.id}` : '/admin/shipping/zones', { ...edit, base_fee: Number(edit.base_fee), per_extra_item_fee: Number(edit.per_extra_item_fee), free_over: edit.free_over ? Number(edit.free_over) : null }),
    onSuccess: () => { setEdit(null); qc.invalidateQueries({ queryKey: ['zones'] }); } });
  const remove = useMutation({ mutationFn: (id: string) => del(`/admin/shipping/zones/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['zones'] }) });
  return (
    <Card title="Delivery charges" padded={false} actions={<Button size="sm" onClick={() => setEdit({ name: '', button_label: '', districts: [], base_fee: 0, per_extra_item_fee: 0, free_over: '', eta: '', position: (q.data?.zones.length ?? 0), is_active: true })}>+ Zone</Button>}>
      <Table head={['Zone', 'Districts', 'First item', 'Each extra', 'Free over', '']}>{q.data?.zones.map((z) => (
        <tr key={z.id}><Td>{z.name}{z.button_label && <Badge className="ml-1">{z.button_label}</Badge>}{!z.is_active && <Badge className="ml-1">off</Badge>}</Td><Td className="max-w-xs text-xs">{z.districts.length ? z.districts.join(', ') : 'Everywhere else'}</Td><Td>৳{z.base_fee}</Td><Td>৳{z.per_extra_item_fee}</Td><Td>{z.free_over ? `৳${z.free_over}` : '—'}</Td>
          <Td className="text-right"><Button size="sm" variant="ghost" onClick={() => setEdit({ ...z, free_over: z.free_over ?? '' })}>Edit</Button><Button size="sm" variant="ghost" className="text-red-600" onClick={() => confirm('Delete this zone?') && remove.mutate(z.id)}>✕</Button></Td></tr>))}</Table>
      <p className="px-4 py-2 text-xs text-ink-mute">The first zone listing a district wins; a zone with no districts covers everywhere else. Charge = first item + each extra item × the extra charge.</p>
      <Modal open={!!edit} onClose={() => setEdit(null)} wide title="Delivery zone" footer={<Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>Save</Button>}>
        {edit && <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Name" className="sm:col-span-2"><Input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
          <Field label="Button label" hint="Its delivery-charge button in new orders"><Input value={edit.button_label ?? ''} maxLength={20} placeholder={edit.name ? edit.name.toUpperCase() : 'DHAKA'}
            onChange={(e) => setEdit({ ...edit, button_label: e.target.value.toUpperCase() })} /></Field>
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
