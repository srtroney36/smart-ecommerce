'use client';
// Dynamic navigation: Header and Category bar colours, text colours, and visibility follow Settings → Theme & colours.
import { ChevronDown, Home, Menu, Phone, Search, ShoppingBag, ShoppingCart, Tag, User, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { Settings } from '@/lib/api';
import { useCart } from '@/lib/cart';

export type NavCategory = { id: string; name: string; handle: string; children: { id: string; name: string; handle: string }[] };

function Logo({ settings, className = '' }: { settings: Settings | null; className?: string }) {
  const name = settings?.store.name ?? 'Store';
  if (settings?.store.logo_url) return <img src={settings.store.logo_url} alt={name} className={`h-10 w-auto ${className}`} />;
  return (
    <span className={`inline-flex items-center gap-2.5 text-current ${className}`}>
      <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand text-xs font-extrabold text-brand-fg shadow-sm">
        {name.slice(0, 1).toUpperCase()}
      </span>
      <span className="text-lg font-semibold tracking-tight">{name}</span>
    </span>
  );
}

function SearchBox({ onDone, autoFocus, inHeader = false }: { onDone?: () => void; autoFocus?: boolean; inHeader?: boolean }) {
  const router = useRouter();
  const [q, setQ] = useState('');
  return (
    <form className="relative w-full" onSubmit={(e) => { e.preventDefault(); if (q.trim()) { router.push(`/search?q=${encodeURIComponent(q.trim())}`); onDone?.(); } }}>
      <Search className={`pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 ${inHeader ? 'text-current opacity-55' : 'text-gray-400'}`} />
      <input
        style={inHeader ? {
          backgroundColor: 'color-mix(in srgb, currentColor 8%, transparent)',
          borderColor: 'color-mix(in srgb, currentColor 18%, transparent)',
        } : undefined}
        className={inHeader
          ? 'w-full rounded-full border py-2 pl-10 pr-4 text-sm text-current placeholder:text-current placeholder:opacity-55 outline-none transition focus:border-brand'
          : 'w-full rounded-lg border border-line bg-gray-50 py-2.5 pl-9 pr-3 text-sm text-ink outline-none focus:border-brand-ink focus:bg-white'}
        placeholder="Search products…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus={autoFocus} aria-label="Search products" />
    </form>
  );
}

const IconLink = ({ href, icon: Icon, label, onClick, badge }: { href?: string; icon: typeof Phone; label: string; onClick?: () => void; badge?: number }) => {
  const inner = (
    <span className="relative flex flex-col items-center gap-0.5 text-current opacity-85 transition-opacity hover:opacity-100">
      <Icon className="h-5 w-5" strokeWidth={1.75} />
      <span className="text-[10px] leading-none">{label}</span>
      {!!badge && <span className="absolute -right-2 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] font-bold text-brand-fg">{badge > 9 ? '9+' : badge}</span>}
    </span>
  );
  return href ? <Link href={href} aria-label={label}>{inner}</Link> : <button onClick={onClick} aria-label={label}>{inner}</button>;
};

function CategoryItem({ c, first }: { c: NavCategory; first: boolean }) {
  const [open, setOpen] = useState(false);
  const cls = `flex h-9 items-center gap-1.5 whitespace-nowrap text-[13px] font-medium text-current opacity-85 transition-opacity hover:opacity-100 lg:h-11 lg:text-sm ${first ? 'pl-0 pr-3 lg:pr-4' : 'px-3 lg:px-4'}`;
  if (!c.children.length) return <li><Link href={`/categories/${c.handle}`} className={cls}>{c.name}</Link></li>;
  return (
    <li className="relative" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <Link href={`/categories/${c.handle}`} className={cls} aria-haspopup="menu" aria-expanded={open}>
        {c.name}<ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </Link>
      {open && (
        <ul role="menu" className="absolute left-0 top-full z-50 min-w-[180px] rounded-b-xl border border-line bg-white py-1.5 text-ink shadow-lg">
          {c.children.map((x) => <li key={x.id}><Link href={`/categories/${x.handle}`} className="block px-4 py-2 text-sm text-ink hover:bg-cream" onClick={() => setOpen(false)}>{x.name}</Link></li>)}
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

  const t = settings?.theme;
  const headerBg = t?.header_custom === false ? '#ffffff' : (t?.header_bg_color || '#18181a');
  const headerFg = t?.header_custom === false ? '#141513' : (t?.header_text_color || '#ffffff');
  const showCategoryBar = (t?.show_category_bar ?? true) && categories.length > 0;
  const catBg = t?.category_bar_custom === false ? (t?.secondary_color || '#18181a') : (t?.category_bar_bg_color || '#232326');
  const catFg = t?.category_bar_custom === false ? (t?.secondary_text_color || '#ffffff') : (t?.category_bar_text_color || '#e4e4e7');
  const hairline = 'color-mix(in srgb, currentColor 14%, transparent)';

  return (
    <>
      <div className="sticky top-0 z-40">
        <header className="h-16 border-b" style={{ backgroundColor: headerBg, color: headerFg, borderColor: hairline }}>
          <nav className="content-container relative flex h-full items-center justify-between gap-6">
            <div className="flex flex-none items-center gap-3">
              <button className="text-current opacity-85 hover:opacity-100 lg:hidden" onClick={() => setMenu(true)} aria-label="Menu"><Menu className="h-6 w-6" /></button>
              <Link href="/" className="hidden lg:block"><Logo settings={settings} /></Link>
            </div>
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center lg:hidden">
              <Link href="/" className="pointer-events-auto"><Logo settings={settings} className="!text-base" /></Link>
            </div>
            <div className="hidden max-w-xl flex-1 lg:block"><SearchBox inHeader /></div>
            <div className="flex flex-none items-center gap-5">
              {hotline && <a href={`tel:${hotline.replace(/\s+/g, '')}`} className="hidden lg:block" aria-label={`Call our hotline ${hotline}`}>
                <span className="flex flex-col items-center gap-0.5 text-current opacity-85 transition-opacity hover:opacity-100"><Phone className="h-5 w-5" strokeWidth={1.75} /><span className="text-[10px] leading-none">{hotline}</span></span></a>}
              <IconLink onClick={() => setOpen(true)} icon={ShoppingCart} label="Cart" badge={count} />
              <span className="hidden lg:block"><IconLink href="/account" icon={User} label="Account" /></span>
              <Link href="/store" className="hidden items-center gap-1.5 rounded-full bg-brand px-4 py-2 text-xs font-semibold text-brand-fg transition hover:brightness-95 lg:inline-flex">
                <ShoppingBag className="h-3.5 w-3.5" />Shop Now
              </Link>
            </div>
          </nav>
        </header>
        {showCategoryBar && (
          <nav aria-label="Product categories" className="border-b" style={{ backgroundColor: catBg, color: catFg, borderColor: hairline }}>
            <ul className="content-container no-scrollbar flex items-center overflow-x-auto">
              <li className="mr-2 flex-shrink-0 border-r pr-2" style={{ borderColor: 'color-mix(in srgb, currentColor 18%, transparent)' }}>
                <Link href="/store" className="flex h-9 items-center gap-1.5 whitespace-nowrap pr-3 text-[13px] font-semibold tracking-wide text-current hover:opacity-80 lg:h-11 lg:pr-4 lg:text-sm">
                  <span className="h-1.5 w-1.5 rounded-full bg-brand" />All Products
                </Link>
              </li>
              {categories.map((c, i) => <CategoryItem key={c.id} c={c} first={i === 0} />)}
            </ul>
          </nav>
        )}
      </div>

      {/* Slide-out menu (phones and tablets) */}
      {menu && (
        <div className="fixed inset-0 z-50 bg-black/50" onMouseDown={(e) => e.target === e.currentTarget && setMenu(false)}>
          <div ref={menuRef} className="flex h-full w-80 max-w-[85vw] flex-col bg-canvas shadow-xl">
            <div className="flex h-16 items-center justify-between border-b px-5" style={{ backgroundColor: headerBg, color: headerFg, borderColor: hairline }}>
              <Logo settings={settings} className="!text-base" />
              <button onClick={() => setMenu(false)} aria-label="Close"><X className="h-6 w-6" /></button>
            </div>
            <nav className="flex-1 overflow-y-auto p-5 text-ink">
              <Link href="/store" onClick={() => setMenu(false)} className="block py-2.5 font-semibold text-brand-ink">All Products</Link>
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
        <div className="fixed inset-0 z-50 bg-canvas p-4 text-ink">
          <div className="flex items-center gap-3"><SearchBox autoFocus onDone={() => setSearch(false)} /><button onClick={() => setSearch(false)} aria-label="Close search"><X className="h-6 w-6" /></button></div>
        </div>
      )}

      {/* Bottom bar (phones) */}
      <nav className="fixed inset-x-0 bottom-0 z-40 flex h-14 items-center border-t md:hidden"
        style={{ backgroundColor: headerBg, color: headerFg, borderColor: hairline }} aria-label="Mobile navigation">
        {[
          { label: 'HOME', icon: Home, href: '/' },
          { label: 'CATEGORIES', icon: Tag, onClick: () => setMenu(true) },
          { label: 'CART', icon: ShoppingCart, onClick: () => setOpen(true), badge: count },
          { label: 'SEARCH', icon: Search, onClick: () => setSearch(true) },
          { label: 'ACCOUNT', icon: User, href: '/account' },
        ].map((b) => {
          const inner = (
            <span className="relative flex h-full flex-col items-center justify-center gap-0.5 text-current opacity-85 hover:opacity-100">
              <span className="relative"><b.icon className="h-5 w-5" strokeWidth={1.75} />
                {!!b.badge && <span className="absolute -right-1.5 -top-1.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-brand text-[8px] font-bold text-brand-fg">{b.badge > 9 ? '9+' : b.badge}</span>}</span>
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
