// The bar across the top of every screen: where you are (breadcrumbs) and, on phones, the menu button.
// Pages with a name only they know (an order number, a product title) set the last crumb with useCrumb().
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { clsx } from './ui.tsx';

const SECTIONS: Record<string, string> = {
  orders: 'Orders', inbox: 'Inbox', products: 'Products', inventory: 'Stock', customers: 'Customers', promotions: 'Promotions',
  content: 'Website', insights: 'Reports', accounting: 'Accounting', ai: 'AI agent', settings: 'Settings',
};
const SUBPAGES: Record<string, Record<string, string>> = {
  orders: { new: 'New order' },
  products: { taxonomy: 'Categories & brands', new: 'New product' },
};
const DETAIL: Record<string, string> = { orders: 'Order', products: 'Product', customers: 'Customer', inbox: 'Conversation' };

// Two contexts: the setter never changes, so pages calling useCrumb don't re-render when the name changes.
const SetCrumb = createContext<(label: string | null) => void>(() => {});
const Crumb = createContext<string | null>(null);

export function CrumbProvider({ children }: { children: ReactNode }) {
  const [crumb, setCrumb] = useState<string | null>(null);
  return <SetCrumb.Provider value={setCrumb}><Crumb.Provider value={crumb}>{children}</Crumb.Provider></SetCrumb.Provider>;
}

// Name the current page's last breadcrumb (e.g. "#1042" or a product's title) while it is on screen.
export function useCrumb(label: string | null | undefined) {
  const set = useContext(SetCrumb);
  useEffect(() => {
    if (!label) return;
    set(label);
    return () => set(null);
  }, [label, set]);
}

function crumbsFor(path: string, named: string | null) {
  const [section, sub] = path.split('/').filter(Boolean);
  const out: { label: string; to?: string }[] = [{ label: 'Home', to: '/' }];
  if (!section || !SECTIONS[section]) return out;
  out.push({ label: SECTIONS[section], to: `/${section}` });
  if (sub) out.push({ label: SUBPAGES[section]?.[sub] ?? named ?? DETAIL[section] ?? sub });
  return out;
}

export function TopBar({ onMenu }: { onMenu: () => void }) {
  const loc = useLocation();
  const crumbs = crumbsFor(loc.pathname, useContext(Crumb));
  return (
    <header className="no-print sticky top-0 z-20 flex h-11 shrink-0 items-center gap-3 border-b border-line bg-white/90 px-4 backdrop-blur md:px-6">
      <button onClick={onMenu} className="rounded-lg p-1.5 text-ink-soft hover:bg-slate-100 md:hidden" aria-label="Menu">☰</button>
      <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
        <ol className="flex min-w-0 items-center gap-1.5 text-[13px]">
          {crumbs.map((c, i) => {
            const last = i === crumbs.length - 1;
            return (
              // On phones only the last two crumbs fit: drop "Home" when there are three.
              <li key={i} className={clsx('flex min-w-0 items-center gap-1.5', i === 0 && crumbs.length > 2 && 'max-sm:hidden')}>
                {i > 0 && <span className={clsx('text-ink-faint', i === 1 && crumbs.length > 2 && 'max-sm:hidden')} aria-hidden>/</span>}
                {last || !c.to
                  ? <span className="truncate font-semibold text-ink" aria-current="page">{c.label}</span>
                  : <Link to={c.to} className="truncate text-ink-mute transition hover:text-ink">{c.label}</Link>}
              </li>
            );
          })}
        </ol>
      </nav>
    </header>
  );
}
