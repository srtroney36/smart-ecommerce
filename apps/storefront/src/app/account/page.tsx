'use client';
// Sign in (password, a code by SMS, or Google, as the shop allows) and the customer's own space.
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { API, store, taka } from '@/lib/api';

type Me = { id: string; name: string; phone: string | null; email: string | null; addresses: { id: string; name: string; phone: string; address: string; area: string | null; district: string; is_default: boolean; is_default_billing: boolean }[] };
type O = { id: string; display_id: number; status: string; fulfillment_status: string; total: number; placed_at: string; items: { title: string; quantity: number; thumbnail: string | null }[] };

export default function Account() {
  const [token, setToken] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => { setToken(localStorage.getItem('customer_token')); setReady(true); }, []);
  const signIn = (t: string) => { localStorage.setItem('customer_token', t); setToken(t); };
  const signOut = async () => { if (token) await store('/store/auth/logout', { body: {}, token }).catch(() => {}); localStorage.removeItem('customer_token'); setToken(null); };
  if (!ready) return null;
  return token ? <Dashboard token={token} onSignOut={signOut} /> : <SignIn onToken={signIn} />;
}

function SignIn({ onToken }: { onToken: (t: string) => void }) {
  const [methods, setMethods] = useState<{ password: boolean; phone_otp: boolean; google: boolean } | null>(null);
  const [mode, setMode] = useState<'login' | 'register' | 'otp'>('login');
  const [f, setF] = useState({ identifier: '', password: '', name: '', phone: '', email: '', code: '' });
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { store<typeof methods>('/store/auth/methods').then((m) => { setMethods(m); if (m && !m.password && m.phone_otp) setMode('otp'); }).catch(() => {}); }, []);
  const go = async (fn: () => Promise<void>) => { setBusy(true); setErr(null); try { await fn(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void go(async () => {
      if (mode === 'login') onToken((await store<{ token: string }>('/store/auth/login', { body: { identifier: f.identifier, password: f.password } })).token);
      else if (mode === 'register') onToken((await store<{ token: string }>('/store/auth/register', { body: { name: f.name, phone: f.phone || undefined, email: f.email || undefined, password: f.password } })).token);
      else if (!sent) { await store('/store/auth/otp/send', { body: { phone: f.phone } }); setSent(true); }
      else onToken((await store<{ token: string }>('/store/auth/otp/verify', { body: { phone: f.phone, code: f.code, name: f.name || undefined } })).token);
    });
  };
  if (!methods) return null;
  return (
    <div className="mx-auto max-w-sm px-4 py-16">
      <h1 className="text-center text-2xl font-semibold md:text-3xl">{mode === 'register' ? 'Create an account' : 'Sign in'}</h1>
      <div className="mt-6 flex justify-center gap-2 text-sm">
        {methods.password && <button onClick={() => setMode('login')} className={mode === 'login' ? 'font-medium underline' : 'text-mute'}>Password</button>}
        {methods.phone_otp && <button onClick={() => { setMode('otp'); setSent(false); }} className={mode === 'otp' ? 'font-medium underline' : 'text-mute'}>Code by SMS</button>}
        {methods.password && <button onClick={() => setMode('register')} className={mode === 'register' ? 'font-medium underline' : 'text-mute'}>New account</button>}
      </div>
      <form onSubmit={submit} className="mt-6 space-y-3">
        {mode === 'login' && <><input className="input" placeholder="Mobile number or email" required value={f.identifier} onChange={(e) => setF({ ...f, identifier: e.target.value })} />
          <input className="input" type="password" placeholder="Password" required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></>}
        {mode === 'register' && <><input className="input" placeholder="Your name" required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          <input className="input" placeholder="Mobile number" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
          <input className="input" type="email" placeholder="Email (optional)" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          <input className="input" type="password" placeholder="Password (8+ characters)" required minLength={8} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></>}
        {mode === 'otp' && <><input className="input" placeholder="Mobile number" required value={f.phone} disabled={sent} onChange={(e) => setF({ ...f, phone: e.target.value })} />
          {sent && <input className="input" placeholder="The code we sent" inputMode="numeric" required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />}</>}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <button className="btn-primary w-full" disabled={busy}>{mode === 'otp' && !sent ? 'Send me a code' : mode === 'register' ? 'Create account' : 'Sign in'}</button>
      </form>
      {methods.google && <a href={`${API}/store/auth/google/start`} className="btn-outline mt-3 w-full">Continue with Google</a>}
      <p className="mt-8 text-center text-sm text-mute">Ordered without an account? <Link href="/order-tracking" className="underline">Track your order</Link></p>
    </div>
  );
}

function Dashboard({ token, onSignOut }: { token: string; onSignOut: () => void }) {
  const [me, setMe] = useState<Me | null>(null);
  const [orders, setOrders] = useState<O[]>([]);
  const [tab, setTab] = useState<'orders' | 'addresses' | 'profile'>('orders');
  // for_delivery / for_billing: make the new address the default (the first address is both on its own).
  const [addr, setAddr] = useState({ name: '', phone: '', address: '', area: '', district: '', for_delivery: false, for_billing: false });
  const makeDefault = async (id: string, kind: 'shipping' | 'billing') => { await store(`/store/me/addresses/${id}/default`, { body: { for: kind }, token }); void load(); };
  const [districts, setDistricts] = useState<string[]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  const load = async () => {
    try {
      setMe((await store<{ customer: Me }>('/store/me', { token })).customer);
      setOrders((await store<{ orders: O[] }>('/store/me/orders', { token })).orders);
    } catch { onSignOut(); }
  };
  useEffect(() => { void load(); store<{ districts: string[] }>('/store/districts').then((r) => setDistricts(r.districts)).catch(() => {}); }, []);
  if (!me) return null;
  return (
    <div className="mx-auto max-w-4xl px-4 py-12">
      <div className="flex items-end justify-between"><div><h1 className="text-2xl font-semibold md:text-3xl">Hello, {me.name || 'there'}</h1><p className="text-sm text-mute">{me.phone ?? me.email}</p></div><button onClick={onSignOut} className="text-sm underline">Sign out</button></div>
      <div className="mt-8 flex gap-4 border-b border-line text-sm">{(['orders', 'addresses', 'profile'] as const).map((t) => (
        <button key={t} onClick={() => setTab(t)} className={`-mb-px border-b-2 pb-2 capitalize ${tab === t ? 'border-ink' : 'border-transparent text-mute'}`}>{t}</button>))}</div>
      {tab === 'orders' && <div className="mt-6 space-y-3">{!orders.length ? <p className="text-mute">No orders yet.</p> : orders.map((o) => (
        <Link key={o.id} href={`/order/${o.id}/confirmed`} className="flex items-center gap-4 rounded-2xl border border-line p-4 hover:border-ink">
          <div className="flex -space-x-2">{o.items.slice(0, 3).map((i, k) => i.thumbnail ? <img key={k} src={i.thumbnail} alt="" className="h-12 w-12 rounded-lg border-2 border-white object-cover" /> : null)}</div>
          <div className="flex-1 text-sm"><b>#{o.display_id}</b> · {new Date(o.placed_at).toLocaleDateString('en-GB')}<div className="text-mute">{o.status === 'cancelled' ? 'Cancelled' : o.fulfillment_status === 'delivered' ? 'Delivered' : o.fulfillment_status === 'shipped' ? 'On its way' : o.status === 'pending' ? 'Waiting for confirmation' : 'Being prepared'}</div></div>
          <span>{taka(o.total)}</span></Link>))}</div>}
      {tab === 'addresses' && <div className="mt-6 grid gap-6 md:grid-cols-2">
        <div className="space-y-3">{me.addresses.map((a) => (
          <div key={a.id} className="rounded-2xl border border-line p-4 text-sm">
            <div className="mb-1 flex flex-wrap gap-1.5 text-xs">
              {a.is_default && <span className="rounded-full bg-ink px-2 py-0.5 text-white">Delivery address</span>}
              {a.is_default_billing && <span className="rounded-full border border-ink px-2 py-0.5">Billing address</span>}
            </div>
            <b>{a.name}</b><div>{a.phone}</div><div className="text-mute">{a.address}{a.area ? `, ${a.area}` : ''}, {a.district}</div>
            <div className="mt-2 flex flex-wrap gap-3 text-xs">
              {!a.is_default && <button className="underline" onClick={() => makeDefault(a.id, 'shipping')}>Deliver here</button>}
              {!a.is_default_billing && <button className="underline" onClick={() => makeDefault(a.id, 'billing')}>Bill here</button>}
              <button className="text-mute underline" onClick={async () => { await store(`/store/me/addresses/${a.id}`, { method: 'DELETE', token }); void load(); }}>Remove</button>
            </div></div>))}</div>
        <form className="space-y-2" onSubmit={async (e) => { e.preventDefault(); try { const { for_delivery, for_billing, ...a } = addr;
          await store('/store/me/addresses', { body: { ...a, area: a.area || undefined, is_default: for_delivery || undefined, is_default_billing: for_billing || undefined }, token });
          setAddr({ ...addr, address: '', area: '', for_delivery: false, for_billing: false }); void load(); } catch (x) { setMsg((x as Error).message); } }}>
          <h3 className="font-medium">Add an address</h3>
          <input className="input" placeholder="Name" required value={addr.name} onChange={(e) => setAddr({ ...addr, name: e.target.value })} />
          <input className="input" placeholder="Mobile" required value={addr.phone} onChange={(e) => setAddr({ ...addr, phone: e.target.value })} />
          <textarea className="input" placeholder="Address" required value={addr.address} onChange={(e) => setAddr({ ...addr, address: e.target.value })} />
          <div className="grid grid-cols-2 gap-2"><input className="input" placeholder="Area" value={addr.area} onChange={(e) => setAddr({ ...addr, area: e.target.value })} />
            <select className="input" required value={addr.district} onChange={(e) => setAddr({ ...addr, district: e.target.value })}><option value="">District</option>{districts.map((d) => <option key={d}>{d}</option>)}</select></div>
          {me.addresses.length > 0 && <div className="space-y-1 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={addr.for_delivery} onChange={(e) => setAddr({ ...addr, for_delivery: e.target.checked })} />Use as my delivery address</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={addr.for_billing} onChange={(e) => setAddr({ ...addr, for_billing: e.target.checked })} />Use as my billing address</label>
          </div>}
          {msg && <p className="text-sm text-red-600">{msg}</p>}<button className="btn-primary">Save address</button>
        </form>
      </div>}
      {tab === 'profile' && <Profile token={token} me={me} onSaved={load} />}
    </div>
  );
}

function Profile({ token, me, onSaved }: { token: string; me: Me; onSaved: () => void }) {
  const [f, setF] = useState({ name: me.name, current_password: '', new_password: '' });
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <form className="mt-6 max-w-sm space-y-3" onSubmit={async (e) => { e.preventDefault(); setMsg(null);
      try { await store('/store/me', { body: { name: f.name, ...(f.new_password ? { current_password: f.current_password, new_password: f.new_password } : {}) }, token }); setMsg('Saved'); onSaved(); } catch (x) { setMsg((x as Error).message); } }}>
      <input className="input" placeholder="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
      <input className="input" type="password" placeholder="Current password" value={f.current_password} onChange={(e) => setF({ ...f, current_password: e.target.value })} />
      <input className="input" type="password" placeholder="New password" minLength={8} value={f.new_password} onChange={(e) => setF({ ...f, new_password: e.target.value })} />
      {msg && <p className="text-sm">{msg}</p>}<button className="btn-primary">Save</button>
    </form>
  );
}
