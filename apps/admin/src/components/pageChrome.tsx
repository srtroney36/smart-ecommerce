// What the dark top bar shows: where you are (breadcrumbs, without Home) and the page's own controls. Pages name the
// last crumb with useCrumb (an order number, a product's title) and put their controls in the bar with <TopBarSlot>.
// Kept apart from TopBar.tsx and ui.tsx so both can use it.
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLocation } from 'react-router-dom';

const SECTIONS: Record<string, string> = {
  orders: 'Orders', inbox: 'Inbox', products: 'Products', inventory: 'Stock', customers: 'Customers', promotions: 'Promotions',
  content: 'Website', insights: 'Reports', accounting: 'Accounting', ai: 'AI agent', settings: 'Settings',
};
const SUBPAGES: Record<string, Record<string, string>> = {
  orders: { new: 'New order' },
  products: { taxonomy: 'Categories, collections & brands', new: 'New product' },
};
const DETAIL: Record<string, string> = { orders: 'Order', products: 'Product', customers: 'Customer', inbox: 'Conversation' };

export type Crumb = { label: string; to?: string };
export function crumbsFor(path: string, named: string | null): Crumb[] {
  const [section, sub] = path.split('/').filter(Boolean);
  if (!section || !SECTIONS[section]) return [{ label: 'Home' }];
  const out: Crumb[] = [{ label: SECTIONS[section], to: `/${section}` }];
  if (sub) out.push({ label: SUBPAGES[section]?.[sub] ?? named ?? DETAIL[section] ?? sub });
  return out;
}

// The page's own name for its last crumb. The setter never changes, so pages calling useCrumb don't re-render.
const SetCrumb = createContext<(label: string | null) => void>(() => {});
const CrumbName = createContext<string | null>(null);
// Where the page's controls go in the bar.
const Slot = createContext<HTMLElement | null>(null);
const SetSlot = createContext<(el: HTMLElement | null) => void>(() => {});

export function CrumbProvider({ children }: { children: ReactNode }) {
  const [crumb, setCrumb] = useState<string | null>(null);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <SetCrumb.Provider value={setCrumb}><CrumbName.Provider value={crumb}>
      <SetSlot.Provider value={setSlot}><Slot.Provider value={slot}>{children}</Slot.Provider></SetSlot.Provider>
    </CrumbName.Provider></SetCrumb.Provider>
  );
}

export function useCrumb(label: string | null | undefined) {
  const set = useContext(SetCrumb);
  useEffect(() => {
    if (!label) return;
    set(label);
    return () => set(null);
  }, [label, set]);
}

export function useCrumbs() {
  const loc = useLocation();
  return crumbsFor(loc.pathname, useContext(CrumbName));
}

// The bar registers its slot element here.
export const useSetSlot = () => useContext(SetSlot);

// Render a page's controls in the top bar.
export function TopBarSlot({ children }: { children: ReactNode }) {
  const slot = useContext(Slot);
  return slot ? createPortal(children, slot) : null;
}
