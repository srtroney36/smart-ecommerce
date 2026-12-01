import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Badge, Button, clsx, ErrorNote, Field, Input, Spinner } from './components/ui.tsx';
import { api, post } from './lib/api.ts';
import { MeProvider, allows, useMe, type Me } from './lib/auth.tsx';
import { useLiveUpdates } from './lib/live.ts';
import { Dashboard } from './pages/Dashboard.tsx';
import { Processing } from './pages/orders/Processing.tsx';
import { OrderList } from './pages/orders/OrderList.tsx';
import { OrderDetail } from './pages/orders/OrderDetail.tsx';
import { NewOrder } from './pages/orders/NewOrder.tsx';
import { Inbox } from './pages/inbox/Inbox.tsx';
import { AiPage } from './pages/ai/AiPage.tsx';
import { ProductList } from './pages/products/ProductList.tsx';
import { ProductEdit } from './pages/products/ProductEdit.tsx';
import { Taxonomy } from './pages/products/Taxonomy.tsx';
import { Inventory } from './pages/inventory/Inventory.tsx';
import { Customers, CustomerDetail } from './pages/Customers.tsx';
import { Promotions } from './pages/Promotions.tsx';
import { Content } from './pages/content/Content.tsx';
import { Accounting } from './pages/accounting/Accounting.tsx';
import { Insights } from './pages/Insights.tsx';
import { Settings } from './pages/settings/Settings.tsx';

const NAV: { to: string; label: string; icon: string; perm?: string; badge?: 'inbox' | 'orders' }[] = [
  { to: '/', label: 'Home', icon: '◧' },
  { to: '/orders', label: 'Orders', icon: '▤', perm: 'orders:read', badge: 'orders' },
  { to: '/inbox', label: 'Inbox', icon: '✉', perm: 'inbox:read', badge: 'inbox' },
  { to: '/products', label: 'Products', icon: '◫', perm: 'products:read' },
  { to: '/inventory', label: 'Stock', icon: '▦', perm: 'inventory:read' },
  { to: '/customers', label: 'Customers', icon: '☺', perm: 'customers:read' },
  { to: '/promotions', label: 'Promotions', icon: '%', perm: 'promotions:read' },
  { to: '/content', label: 'Website', icon: '◰', perm: 'content:read' },
  { to: '/insights', label: 'Reports', icon: '▲', perm: 'insights:read' },
  { to: '/accounting', label: 'Accounting', icon: '৳', perm: 'accounting:read' },
  { to: '/ai', label: 'AI agent', icon: '✦', perm: 'ai:read' },
  { to: '/settings', label: 'Settings', icon: '⚙', perm: 'settings:read' },
];

function toRgbChannels(hex: string | undefined, fallback: string) {
  const s = (hex ?? '').trim().replace(/^#/, '');
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return fallback;
  const n = parseInt(full, 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
}

export function App() {
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/admin/auth/me'), retry: false });
  const pub = useQuery({ queryKey: ['public-theme'], queryFn: () => api<{ theme?: Record<string, string> }>('/store/settings') });
  useEffect(() => {
    const t = pub.data?.theme;
    if (!t) return;
    const root = document.documentElement.style;
    root.setProperty('--admin-primary', toRgbChannels(t.primary_color, '121 214 1'));
    root.setProperty('--admin-primary-fg', toRgbChannels(t.primary_text_color, '20 25 11'));
    root.setProperty('--admin-secondary', toRgbChannels(t.secondary_color, '21 21 23'));
    root.setProperty('--admin-secondary-fg', toRgbChannels(t.secondary_text_color, '255 255 255'));
  }, [pub.data]);
  if (me.isLoading) return <Spinner className="pt-40" />;
  if (!me.data) return <SignIn />;
  return <MeProvider me={me.data}><Shell /></MeProvider>;
}

function SignIn() {
  const qc = useQueryClient();
  const setup = useQuery({ queryKey: ['setup'], queryFn: () => api<{ needs_setup: boolean }>('/admin/auth/setup') });
  const [f, setF] = useState({ email: '', password: '', name: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const first = setup.data?.needs_setup;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await post(first ? '/admin/auth/setup' : '/admin/auth/login', first ? f : { email: f.email, password: f.password });
      await qc.invalidateQueries({ queryKey: ['me'] });
    } catch (x) { setErr(x); } finally { setBusy(false); }
  };
  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas p-4">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-2xl border border-line bg-white p-7 shadow-sm">
        <div className="flex items-center gap-2.5 pb-1">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-obsidian text-sm font-bold text-brand-lime shadow-sm">
            <span className="h-3.5 w-3.5 rounded-full bg-brand-lime" />
          </div>
          <span className="text-sm font-semibold tracking-tight text-ink">Smart Commerce</span>
        </div>
        <div>
          <h1 className="text-lg font-semibold">{first ? 'Set up your store' : 'Sign in'}</h1>
          <p className="text-sm text-ink-mute">{first ? 'Create the owner account. You can invite your team afterwards.' : 'Welcome back.'}</p>
        </div>
        {first && <Field label="Your name"><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /></Field>}
        <Field label="Email"><Input type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required autoFocus /></Field>
        <Field label="Password" hint={first ? 'At least 8 characters' : undefined}><Input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required minLength={first ? 8 : 1} /></Field>
        <ErrorNote error={err} />
        <Button variant="primary" className="w-full" loading={busy}>{first ? 'Create owner account' : 'Sign in'}</Button>
      </form>
    </div>
  );
}

function Shell() {
  useLiveUpdates();
  const me = useMe();
  const qc = useQueryClient();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const can = (p?: string) => !p || allows(me.permissions, p);
  const inbox = useQuery({ queryKey: ['inbox-counts'], queryFn: () => api<{ needs_you: number; drafts: number }>('/admin/inbox/counts'), enabled: can('inbox:read'), refetchInterval: 60_000 });
  const processing = useQuery({ queryKey: ['processing'], queryFn: () => api<{ stages: Record<string, { count: number }> }>('/admin/orders/processing'), enabled: can('orders:read'), refetchInterval: 60_000 });
  const badge = (b?: 'inbox' | 'orders') => b === 'inbox' ? (inbox.data ? inbox.data.needs_you + inbox.data.drafts : 0) : b === 'orders' ? processing.data?.stages.to_confirm?.count ?? 0 : 0;
  const nav = NAV.filter((n) => can(n.perm));
  const guard = (perm: string, el: ReactNode) => (can(perm) ? el : <Navigate to="/" />);
  const full = loc.pathname.startsWith('/inbox');
  return (
    <div className="flex min-h-screen bg-canvas">
      <aside className={clsx('no-print fixed inset-y-0 left-0 z-40 flex w-56 shrink-0 flex-col border-r border-[#2A2B2F] bg-[#151517] text-white transition-transform md:static md:translate-x-0', open ? 'translate-x-0' : '-translate-x-full')}>
        <div className="flex h-14 items-center gap-2.5 border-b border-[#2A2B2F] px-4">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-lime text-sm font-extrabold text-brand-limeFg">S</div>
          <span className="font-semibold tracking-tight text-white">Store admin</span>
        </div>
        <nav className="flex-1 space-y-0.5 overflow-y-auto p-2">
          {nav.map((n) => {
            const count = badge(n.badge);
            return (
              <NavLink key={n.to} to={n.to} end={n.to === '/'} onClick={() => setOpen(false)}
                className={({ isActive }) => clsx('flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors',
                  isActive ? 'bg-[#263319] font-medium text-brand-onDark ring-1 ring-inset ring-brand-lime/25' : 'text-zinc-400 hover:bg-white/[0.06] hover:text-white')}>
                {({ isActive }) => (
                  <>
                    <span className={clsx('w-4 text-center', isActive ? 'text-brand-lime' : 'text-zinc-500')}>{n.icon}</span>
                    <span className="flex-1">{n.label}</span>
                    {count > 0 && (
                      <span className={clsx('rounded-full px-2 py-0.5 text-[11px] font-bold leading-none tabular-nums',
                        isActive || n.badge === 'inbox' ? 'bg-brand-lime text-brand-limeFg' : 'bg-white/15 text-zinc-200')}>
                        {count}
                      </span>
                    )}
                  </>
                )}
              </NavLink>
            );
          })}
        </nav>
        <div className="border-t border-[#2A2B2F] p-3 text-sm">
          <div className="truncate font-medium text-zinc-100">{me.user.name}</div>
          <div className="truncate text-xs text-zinc-400">{me.user.email}</div>
          <button className="mt-1 text-xs font-medium text-brand-onDark hover:underline" onClick={async () => { await post('/admin/auth/logout'); qc.clear(); location.href = '/'; }}>Sign out</button>
        </div>
      </aside>
      {open && <div className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={() => setOpen(false)} />}
      <main className="min-w-0 flex-1">
        <div className="no-print flex h-14 items-center gap-2.5 border-b border-[#2A2B2F] bg-[#151517] px-4 text-white md:hidden">
          <button onClick={() => setOpen(true)} className="rounded p-1.5 text-zinc-200 hover:bg-white/10" aria-label="Menu">☰</button>
          <div className="flex h-6 w-6 items-center justify-center rounded-md bg-brand-lime text-xs font-extrabold text-brand-limeFg">S</div>
          <span className="text-sm font-semibold">Store admin</span>
        </div>
        <div className={clsx(full ? '' : 'mx-auto max-w-7xl p-4 md:p-6')}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/orders" element={guard('orders:read', <Processing />)} />
            <Route path="/orders/all" element={guard('orders:read', <OrderList />)} />
            <Route path="/orders/new" element={guard('orders:write', <NewOrder />)} />
            <Route path="/orders/:id" element={guard('orders:read', <OrderDetail />)} />
            <Route path="/inbox" element={guard('inbox:read', <Inbox />)} />
            <Route path="/inbox/:id" element={guard('inbox:read', <Inbox />)} />
            <Route path="/ai" element={guard('ai:read', <AiPage />)} />
            <Route path="/products" element={guard('products:read', <ProductList />)} />
            <Route path="/products/taxonomy" element={guard('products:read', <Taxonomy />)} />
            <Route path="/products/:id" element={guard('products:read', <ProductEdit />)} />
            <Route path="/inventory" element={guard('inventory:read', <Inventory />)} />
            <Route path="/customers" element={guard('customers:read', <Customers />)} />
            <Route path="/customers/:id" element={guard('customers:read', <CustomerDetail />)} />
            <Route path="/promotions" element={guard('promotions:read', <Promotions />)} />
            <Route path="/content" element={guard('content:read', <Content />)} />
            <Route path="/insights" element={guard('insights:read', <Insights />)} />
            <Route path="/accounting" element={guard('accounting:read', <Accounting />)} />
            <Route path="/settings" element={guard('settings:read', <Settings />)} />
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
        </div>
      </main>
    </div>
  );
}
