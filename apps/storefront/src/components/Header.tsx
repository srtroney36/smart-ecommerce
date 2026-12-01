'use client';
// Buno's navigation: the header (logo, search, hotline / store / cart / account), the black category bar with
// dropdowns, a slide-out menu and full-screen search on phones, and the black bottom bar on phones.
import { ChevronDown, Home, Menu, Phone, Search, ShoppingBag, ShoppingCart, Tag, User, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { Settings } from '@/lib/api';
import { useCart } from '@/lib/cart';

export type NavCategory = { id: string; name: string; handle: string; children: { id: string; name: string; handle: string }[] };

function Logo({ settings, className = '' }: { settings: Settings | null; className?: string }) {
  const name = settings?.store.name ?? 'Store';
  return settings?.store.logo_url
    ? <img src={settings.store.logo_url} alt={name} className={`h-10 w-auto ${className}`} />
    : <span className={`text-xl font-semibold uppercase tracking-wide ${className}`}>{name}</span>;
}

function SearchBox({ onDone, autoFocus }: { onDone?: () => void; autoFocus?: boolean }) {
  const router = useRouter();
  const [q, setQ] = useState('');
  return (
    <form className="relative w-full" onSubmit={(e) => { e.preventDefault(); if (q.trim()) { router.push(`/search?q=${encodeURIComponent(q.trim())}`); onDone?.(); } }}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
      <input className="w-full rounded-lg border border-line bg-gray-50 py-2.5 pl-9 pr-3 text-sm outline-none focus:border-gray-900 focus:bg-white"
        placeholder="Search products…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus={autoFocus} aria-label="Search products" />
    </form>
  );
}

const IconLink = ({ href, icon: Icon, label, onClick, badge }: { href?: string; icon: typeof Phone; label: string; onClick?: () => void; badge?: number }) => {
  const inner = (
    <span className="relative flex flex-col items-center gap-0.5 text-gray-600 transition-colors hover:text-ink">
      <Icon className="h-5 w-5" strokeWidth={1.75} />
      <span className="text-[10px] leading-none">{label}</span>
      {!!badge && <span className="absolute -right-2 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] font-bold text-white">{badge > 9 ? '9+' : badge}</span>}
    </span>
  );
  return href ? <Link href={href} aria-label={label}>{inner}</Link> : <button onClick={onClick} aria-label={label}>{inner}</button>;
};

function CategoryItem({ c, first }: { c: NavCategory; first: boolean }) {
  const [open, setOpen] = useState(false);
  const cls = `flex h-9 items-center gap-1.5 whitespace-nowrap text-[13px] font-medium text-white transition-colors hover:bg-white/10 lg:h-12 lg:text-sm ${first ? 'pl-0 pr-3 lg:pr-4' : 'px-3 lg:px-4'}`;
  if (!c.children.length) return <li><Link href={`/categories/${c.handle}`} className={cls}>{c.name}</Link></li>;
  return (
    <li className="relative" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <Link href={`/categories/${c.handle}`} className={cls} aria-haspopup="menu" aria-expanded={open}>
        {c.name}<ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </Link>
      {open && (
        <ul role="menu" className="absolute left-0 top-full z-50 min-w-[180px] rounded-b border border-line bg-white py-1 shadow-md">
          {c.children.map((x) => <li key={x.id}><Link href={`/categories/${x.handle}`} className="block px-4 py-2 text-sm text-ink hover:bg-gray-50" onClick={() => setOpen(false)}>{x.name}</Link></li>)}
        </ul>
      )}
    </li>
  );
}

export function Header({ settings, categories }: { settings: Settings | null; categories: NavCategory[] }) {
  const { count, setOpen } = useCart();
  const [menu, setMenu] = useState(false);
  const [search, setSearch] = useState(false);
  const hotline = settings?.store.hotline || settings?.store.order_phone || '';
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => { document.body.style.overflow = menu || search ? 'hidden' : ''; }, [menu, search]);

  return (
    <>
      <div className="sticky top-0 z-40">
        <header className="h-16 border-b border-line bg-white">
          <nav className="content-container relative flex h-full items-center justify-between gap-6">
            <div className="flex flex-none items-center gap-3">
              <button className="lg:hidden" onClick={() => setMenu(true)} aria-label="Menu"><Menu className="h-6 w-6" /></button>
              <Link href="/" className="hidden lg:block"><Logo settings={settings} /></Link>
            </div>
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center lg:hidden">
              <Link href="/" className="pointer-events-auto"><Logo settings={settings} className="!text-lg" /></Link>
            </div>
            <div className="hidden max-w-xl flex-1 lg:block"><SearchBox /></div>
            <div className="flex flex-none items-center gap-6">
              {hotline && <a href={`tel:${hotline.replace(/\s+/g, '')}`} className="hidden lg:block" aria-label={`Call our hotline ${hotline}`}>
                <span className="flex flex-col items-center gap-0.5 text-gray-600 hover:text-ink"><Phone className="h-5 w-5" strokeWidth={1.75} /><span className="text-[10px] leading-none">{hotline}</span></span></a>}
              <span className="hidden lg:block"><IconLink href="/store" icon={ShoppingBag} label="Store" /></span>
              <IconLink onClick={() => setOpen(true)} icon={ShoppingCart} label="Cart" badge={count} />
              <span className="hidden lg:block"><IconLink href="/account" icon={User} label="Account" /></span>
            </div>
          </nav>
        </header>
        {categories.length > 0 && (
          <nav aria-label="Product categories" className="bg-brand">
            <ul className="content-container no-scrollbar flex items-center overflow-x-auto">
              <li className="mr-2 flex-shrink-0 border-r border-white/20 pr-2">
                <Link href="/store" className="flex h-9 items-center whitespace-nowrap pr-3 text-[13px] font-semibold tracking-wide text-white/90 hover:bg-white/10 lg:h-12 lg:pr-4 lg:text-sm">All Products</Link>
              </li>
              {categories.map((c, i) => <CategoryItem key={c.id} c={c} first={i === 0} />)}
            </ul>
          </nav>
        )}
      </div>

      {/* Slide-out menu (phones and tablets) */}
      {menu && (
        <div className="fixed inset-0 z-50 bg-black/40" onMouseDown={(e) => e.target === e.currentTarget && setMenu(false)}>
          <div ref={menuRef} className="flex h-full w-80 max-w-[85vw] flex-col bg-white shadow-xl">
            <div className="flex h-16 items-center justify-between border-b border-line px-5"><Logo settings={settings} className="!text-lg" /><button onClick={() => setMenu(false)} aria-label="Close"><X className="h-6 w-6" /></button></div>
            <nav className="flex-1 overflow-y-auto p-5">
              <Link href="/store" onClick={() => setMenu(false)} className="block py-2.5 font-semibold">All Products</Link>
              {categories.map((c) => (
                <div key={c.id}>
                  <Link href={`/categories/${c.handle}`} onClick={() => setMenu(false)} className="block py-2.5">{c.name}</Link>
                  {c.children.map((x) => <Link key={x.id} href={`/categories/${x.handle}`} onClick={() => setMenu(false)} className="block py-1.5 pl-4 text-sm text-mute">{x.name}</Link>)}
                </div>
              ))}
              <div className="mt-4 space-y-1 border-t border-line pt-4 text-sm">
                <Link href="/order-tracking" onClick={() => setMenu(false)} className="block py-2">Track your order</Link>
                <Link href="/account" onClick={() => setMenu(false)} className="block py-2">My account</Link>
                <Link href="/blog" onClick={() => setMenu(false)} className="block py-2">Blog</Link>
                {hotline && <a href={`tel:${hotline}`} className="flex items-center gap-2 py-2"><Phone className="h-4 w-4" />{hotline}</a>}
              </div>
            </nav>
          </div>
        </div>
      )}

      {/* Full-screen search (phones) */}
      {search && (
        <div className="fixed inset-0 z-50 bg-white p-4">
          <div className="flex items-center gap-3"><SearchBox autoFocus onDone={() => setSearch(false)} /><button onClick={() => setSearch(false)} aria-label="Close search"><X className="h-6 w-6" /></button></div>
        </div>
      )}

      {/* Bottom bar (phones) */}
      <nav className="fixed inset-x-0 bottom-0 z-40 flex h-14 items-center bg-brand md:hidden" aria-label="Mobile navigation">
        {[
          { label: 'HOME', icon: Home, href: '/' },
          { label: 'CATEGORIES', icon: Tag, onClick: () => setMenu(true) },
          { label: 'CART', icon: ShoppingCart, onClick: () => setOpen(true), badge: count },
          { label: 'SEARCH', icon: Search, onClick: () => setSearch(true) },
          { label: 'ACCOUNT', icon: User, href: '/account' },
        ].map((b) => {
          const inner = (
            <span className="relative flex h-full flex-col items-center justify-center gap-0.5 text-white/90 hover:text-white">
              <span className="relative"><b.icon className="h-5 w-5" strokeWidth={1.75} />
                {!!b.badge && <span className="absolute -right-1.5 -top-1.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-white text-[8px] font-bold text-ink">{b.badge > 9 ? '9+' : b.badge}</span>}</span>
              <span className="text-[9px] font-medium leading-none">{b.label}</span>
            </span>
          );
          return b.href
            ? <Link key={b.label} href={b.href} className="h-full flex-1" aria-label={b.label}>{inner}</Link>
            : <button key={b.label} onClick={b.onClick} className="h-full flex-1" aria-label={b.label}>{inner}</button>;
        })}
      </nav>
    </>
  );
}
