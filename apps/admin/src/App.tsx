import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Badge, Button, clsx, ErrorNote, Field, Input, Spinner } from './components/ui.tsx';
import { api, post } from './lib/api.ts';
import { MeProvider, allows, useMe, type Me } from './lib/auth.tsx';
import { CrumbProvider, TopBar } from './components/TopBar.tsx';
import { Sidebar, type IconName } from './components/Sidebar.tsx';
import { NewOrderProvider, useNewOrder } from './pages/orders/NewOrderDialog.tsx';
import { EditOrderProvider } from './pages/orders/EditOrderDialog.tsx';
import { useLiveUpdates } from './lib/live.ts';
import { Dashboard } from './pages/Dashboard.tsx';
import { Orders } from './pages/orders/Orders.tsx';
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

const NAV: { to: string; label: string; icon: IconName; perm?: string; badge?: 'inbox' | 'orders' }[] = [
  { to: '/', label: 'Home', icon: 'home' },
  { to: '/orders', label: 'Orders', icon: 'orders', perm: 'orders:read', badge: 'orders' },
  { to: '/inbox', label: 'Inbox', icon: 'inbox', perm: 'inbox:read', badge: 'inbox' },
  { to: '/products', label: 'Products', icon: 'products', perm: 'products:read' },
  { to: '/inventory', label: 'Stock', icon: 'stock', perm: 'inventory:read' },
  { to: '/customers', label: 'Customers', icon: 'customers', perm: 'customers:read' },
  { to: '/promotions', label: 'Promotions', icon: 'promotions', perm: 'promotions:read' },
  { to: '/content', label: 'Website', icon: 'website', perm: 'content:read' },
  { to: '/insights', label: 'Reports', icon: 'reports', perm: 'insights:read' },
  { to: '/accounting', label: 'Accounting', icon: 'accounting', perm: 'accounting:read' },
  { to: '/ai', label: 'AI agent', icon: 'ai', perm: 'ai:read' },
  { to: '/settings', label: 'Settings', icon: 'settings', perm: 'settings:read' },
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
  // Only the first check shows the spinner. A background refetch (tab focus, reconnect) of a signed-out session
  // flips the query back to pending, and swapping in the spinner then would unmount the sign-in form and lose what was typed.
  if (!me.isFetched) return <Spinner className="pt-40" />;
  if (!me.data) return <SignIn />;
  return <MeProvider me={me.data}><CrumbProvider><NewOrderProvider><EditOrderProvider><Shell /></EditOrderProvider></NewOrderProvider></CrumbProvider></MeProvider>;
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
  // Full-height pages lay themselves out (their own scrolling parts): the inbox, and the orders list.
  const full = loc.pathname.startsWith('/inbox') || loc.pathname === '/orders';
  const newOrder = useNewOrder();
  const [panel, setPanel] = useState(true);
  // N, anywhere outside a text field: a new order.
  useEffect(() => {
    if (!can('orders:write')) return;
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key.toLowerCase() !== 'n' || e.metaKey || e.ctrlKey || e.altKey || t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName)) return;
      if (document.querySelector('[role=dialog], .fixed.inset-0')) return; // not while a window is open
      e.preventDefault();
      newOrder();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [newOrder]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    // One dark frame (the sidebar and the top bar); the page sits in a light panel with its corner rounded where they meet,
    // and scrolls inside it, so the bar never scrolls away.
    <div className="flex h-screen overflow-hidden bg-[#151517] print:block print:h-auto print:overflow-visible print:bg-white">
      <Sidebar items={nav.map((n) => ({ to: n.to, label: n.label, icon: n.icon, badge: badge(n.badge) }))} user={me.user} newOrder={can('orders:write')} onNewOrder={newOrder}
        mobileOpen={open} onMobileClose={() => setOpen(false)} onPanelChange={setPanel}
        onSignOut={async () => { await post('/admin/auth/logout'); qc.clear(); location.href = '/'; }} />
      <main className="flex min-w-0 flex-1 flex-col print:block">
        <TopBar onMenu={() => setOpen(true)} />
        {/* data-content-area: the white page area; windows like New order centre themselves in it, not on the whole screen. */}
        <div data-content-area className={clsx('min-h-0 flex-1 bg-canvas print:overflow-visible print:rounded-none', panel && 'md:rounded-tl-2xl', full ? 'overflow-hidden' : 'overflow-auto p-4 md:px-8 md:py-6')}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/orders" element={guard('orders:read', <Orders />)} />
            {/* The old "All orders" page is the Orders page's All tab now. */}
            <Route path="/orders/all" element={<Navigate to={`/orders${loc.search}`} replace />} />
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
