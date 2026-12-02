// The navigation. On wide screens it rests as a rail of icons, opens over the page while the pointer is on it and
// closes when it leaves (like Meta's), or stays open when pinned. On phones it's a drawer from the menu button.
// New order sits at the top on every page.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { clsx } from './ui.tsx';

export type NavItem = { to: string; label: string; icon: IconName; badge?: number };

const I = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{d}</svg>
);
export const ICONS = {
  home: I(<><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V20h5v-6h4v6h5V9.5" /></>),
  orders: I(<><path d="M6 3h12l1 4H5l1-4Z" /><path d="M5 7h14v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7Z" /><path d="M9 11h6M9 15h4" /></>),
  inbox: I(<><path d="M4 5h16v11H9l-5 4V5Z" /><path d="M8 9h8M8 12h5" /></>),
  products: I(<><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z" /><circle cx="7.5" cy="7.5" r="1.5" /></>),
  stock: I(<><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" /><path d="m4 7.5 8 4.5 8-4.5M12 12v9" /></>),
  customers: I(<><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5" /><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18.5 14.8c1.6.8 2.6 2.6 3 5.2" /></>),
  promotions: I(<><path d="M19 5 5 19" /><circle cx="7" cy="7" r="2.5" /><circle cx="17" cy="17" r="2.5" /></>),
  website: I(<><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z" /></>),
  reports: I(<><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></>),
  accounting: I(<><rect x="3" y="6" width="18" height="13" rx="2" /><path d="M3 10h18M16 14.5h2" /><path d="M7 6V4h10v2" /></>),
  ai: I(<><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" /></>),
  settings: I(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z" /></>),
};
export type IconName = keyof typeof ICONS;
const PinIcon = ({ on }: { on: boolean }) => (
  <svg viewBox="0 0 24 24" className="h-[18px] w-[18px] shrink-0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M9 4v16" />{on ? <path d="m15.5 10-2 2 2 2" /> : <path d="m13.5 10 2 2-2 2" />}
  </svg>
);

export function Sidebar({ items, user, onSignOut, newOrder, onNewOrder, mobileOpen, onMobileClose, onPanelChange }: {
  items: NavItem[]; user: { name: string; email: string }; onSignOut: () => void; newOrder: boolean; onNewOrder: () => void; mobileOpen: boolean; onMobileClose: () => void;
  onPanelChange?: (open: boolean) => void;
}) {
  // Open as a panel unless it was collapsed to the rail.
  const [pinned, setPinned] = useState(() => localStorage.getItem('sidebar.pinned') !== '0');
  useEffect(() => { localStorage.setItem('sidebar.pinned', pinned ? '1' : '0'); onPanelChange?.(pinned); }, [pinned]); // eslint-disable-line react-hooks/exhaustive-deps
  // Hover opens it (a short delay, so passing over it on the way somewhere doesn't), leaving closes it.
  const [hover, setHover] = useState(false);
  const timer = useRef<number>();
  const enter = () => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setHover(true), 120); };
  const leave = () => { window.clearTimeout(timer.current); setHover(false); };
  const wide = pinned || hover || mobileOpen;

  return (
    <>
      {/* Keeps the page clear of the rail (or of the whole sidebar when pinned). */}
      <div className={clsx('no-print hidden shrink-0 transition-[width] duration-200 md:block', pinned ? 'w-48' : 'w-14')} />
      <aside onMouseEnter={enter} onMouseLeave={leave}
        className={clsx('no-print fixed inset-y-0 left-0 z-40 flex flex-col overflow-hidden bg-[#151517] text-white transition-[width,transform] duration-200',
          wide ? 'w-48' : 'w-14', hover && !pinned && 'shadow-2xl shadow-black/40',
          mobileOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0')}>
        {/* At the very top: open as a normal side panel beside the page (pinned), or rest as a rail that opens over the
            page on hover. */}
        <div className="hidden shrink-0 px-2 pt-3 md:block">
          <button type="button" onClick={() => { setPinned((v) => !v); setHover(false); }} aria-pressed={pinned}
            title={pinned ? 'Collapse to a rail (opens on hover)' : 'Open as a side panel beside the page'}
            className="flex h-9 w-full items-center gap-3 rounded-lg px-[11px] text-[13px] text-zinc-400 transition hover:bg-white/[0.07] hover:text-white">
            <PinIcon on={pinned} />
            <span className={clsx('whitespace-nowrap transition-opacity', wide ? 'opacity-100' : 'opacity-0')}>{pinned ? 'Collapse to rail' : 'Keep panel open'}</span>
          </button>
        </div>

        {newOrder && (
          <div className="px-2 pb-2 pt-2">
            <button type="button" onClick={() => { onMobileClose(); onNewOrder(); }} title="New order (N)"
              className="flex h-11 w-full items-center gap-3 overflow-hidden rounded-lg bg-brand-lime px-[10px] text-left text-[15px] font-semibold text-brand-limeFg shadow-sm transition hover:brightness-95">
              <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden><path d="M12 5v14M5 12h14" /></svg>
              <span className={clsx('flex-1 whitespace-nowrap transition-opacity', wide ? 'opacity-100' : 'opacity-0')}>New order</span>
              <kbd className={clsx('rounded border border-brand-limeFg/20 px-1.5 text-[11px] font-medium transition-opacity', wide ? 'opacity-60' : 'opacity-0')}>N</kbd>
            </button>
          </div>
        )}

        <nav className="flex-1 space-y-0.5 overflow-y-auto overflow-x-hidden px-2 py-2">
          {items.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'} onClick={onMobileClose} title={wide ? undefined : n.label}
              className={({ isActive }) => clsx('relative flex h-11 items-center gap-3 rounded-lg px-[10px] text-[15px] transition-colors',
                isActive ? 'bg-[#263319] font-medium text-brand-onDark' : 'text-zinc-400 hover:bg-white/[0.07] hover:text-white')}>
              {({ isActive }) => (
                <>
                  <span className={isActive ? 'text-brand-lime' : ''}>{ICONS[n.icon]}</span>
                  <span className={clsx('flex-1 whitespace-nowrap transition-opacity', wide ? 'opacity-100' : 'opacity-0')}>{n.label}</span>
                  {!!n.badge && (wide
                    ? <span className="rounded-full bg-brand-lime px-2 py-0.5 text-[11px] font-bold leading-none tabular-nums text-brand-limeFg">{n.badge}</span>
                    : <span className="absolute left-[25px] top-1 min-w-[18px] rounded-full bg-brand-lime px-1 text-center text-[10px] font-bold leading-[18px] text-brand-limeFg">{n.badge}</span>)}
                </>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="shrink-0 border-t border-[#2A2B2F] px-2 py-3">
          <div className="flex items-center gap-3 px-[2px] py-1">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-sm font-semibold text-zinc-100">{(user.name || user.email).slice(0, 1).toUpperCase()}</span>
            <span className={clsx('min-w-0 flex-1 transition-opacity', wide ? 'opacity-100' : 'opacity-0')}>
              <span className="block truncate text-sm font-medium text-zinc-100">{user.name}</span>
              <button className="text-[13px] font-medium text-brand-onDark hover:underline" onClick={onSignOut}>Sign out</button>
            </span>
          </div>
        </div>
      </aside>
      {mobileOpen && <div className="fixed inset-0 z-30 bg-black/50 md:hidden" onClick={onMobileClose} />}
    </>
  );
}
