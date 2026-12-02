// A row of tabs. On demand (the default): a tab shows only while it holds something (its count above zero), plus
// the open one and those marked `keep`; a button at the end says how many are hidden ("2 hidden") and shows them
// ("Hide empty" tucks them away again). Either way, a row too long for
// the space scrolls, with an arrow at each end that has more; the open tab is scrolled into view.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clsx } from './ui.tsx';

export type Tab = { value: string; label: string; count?: number | null; dot?: string | null; title?: string; keep?: boolean };

// Show every tab, or only those with something in them: remembered on this device.
export function useAllTabs(): [boolean, (v: boolean) => void] {
  const [all, setAll] = useState(() => localStorage.getItem('orders.allTabs') === '1');
  useEffect(() => { localStorage.setItem('orders.allTabs', all ? '1' : '0'); }, [all]);
  return [all, setAll];
}

export function TabStrip({ tabs, value, onChange, all = true, onAll, what = 'stages' }: {
  // Without onAll every tab shows, empty or not (no button).
  tabs: Tab[]; value: string; onChange: (v: string) => void; all?: boolean; onAll?: (v: boolean) => void; what?: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ left: false, right: false });
  // Unknown counts (still loading) show, so the row doesn't jump when they arrive.
  const visible = (t: Tab) => t.keep || t.value === value || t.count == null || t.count > 0;
  const shown = all ? tabs : tabs.filter(visible);
  // The empty ones: hidden (on demand) or shown (all). Named in the button's tooltip.
  const empty = tabs.filter((t) => !visible(t));

  const measure = () => {
    const el = row.current;
    if (!el) return;
    setEdge({ left: el.scrollLeft > 1, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 1 });
  };
  useLayoutEffect(measure, [shown.length, all]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const ro = new ResizeObserver(measure);
    if (row.current) ro.observe(row.current);
    return () => ro.disconnect();
  }, []);
  // The open tab in view (on opening, and when the row changes under it).
  useEffect(() => {
    row.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    measure();
  }, [value, all]); // eslint-disable-line react-hooks/exhaustive-deps
  const scroll = (dir: 1 | -1) => row.current?.scrollBy({ left: dir * Math.max(120, row.current.clientWidth * 0.6), behavior: 'smooth' });

  return (
    <div className="-mb-px flex min-w-0 flex-1 items-stretch">
      <div className="relative flex min-w-0 flex-1">
        <div ref={row} role="tablist" aria-label={what} onScroll={measure}
          className="flex min-w-0 flex-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {shown.map((t) => <TabButton key={t.value} t={t} on={t.value === value} onClick={() => onChange(t.value)} />)}
        </div>
        {edge.left && <Arrow side="left" onClick={() => scroll(-1)} />}
        {edge.right && <Arrow side="right" onClick={() => scroll(1)} />}
      </div>
      {/* Says what it does: "2 hidden" (tabs with no orders, tucked away) shows them; "Hide empty" tucks them away again. */}
      {empty.length > 0 && onAll && (
        <button type="button" onClick={() => onAll(!all)}
          aria-label={all ? `Hide empty ${what}` : `Show ${empty.length} hidden ${what}`}
          title={all ? `Hide the ${what} with no orders: ${empty.map((t) => t.label).join(', ')}`
            : `${empty.length} ${what} with no orders ${empty.length === 1 ? 'is' : 'are'} hidden: ${empty.map((t) => t.label).join(', ')}. Click to show ${empty.length === 1 ? 'it' : 'them'}.`}
          className="ml-1.5 flex h-7 shrink-0 items-center gap-1.5 self-center whitespace-nowrap rounded-full border border-dashed border-slate-300 px-2.5 text-[12px] font-medium text-ink-mute transition hover:border-slate-400 hover:bg-slate-50 hover:text-ink">
          {all ? <EyeOff /> : <Eye />}
          {all ? 'Hide empty' : <span><span className="tabular-nums">{empty.length}</span> hidden</span>}
        </button>
      )}
    </div>
  );
}

const Eye = () => (
  <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M1.8 10S4.8 4.5 10 4.5 18.2 10 18.2 10 15.2 15.5 10 15.5 1.8 10 1.8 10Z" /><circle cx="10" cy="10" r="2.5" /></svg>
);
const EyeOff = () => (
  <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M8.2 4.7A8 8 0 0 1 10 4.5c5.2 0 8.2 5.5 8.2 5.5a14 14 0 0 1-2.3 2.9M5.4 6A14 14 0 0 0 1.8 10s3 5.5 8.2 5.5c1.3 0 2.5-.3 3.5-.8" />
    <path d="M8.2 8.3a2.5 2.5 0 0 0 3.5 3.5M2.5 2.5l15 15" /></svg>
);

function Arrow({ side, onClick }: { side: 'left' | 'right'; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} aria-label={side === 'left' ? 'Scroll left' : 'Scroll right'} tabIndex={-1}
      className={clsx('absolute inset-y-0 z-10 flex w-9 items-center text-ink-mute transition hover:text-ink',
        side === 'left' ? 'left-0 justify-start bg-gradient-to-r from-white via-white/90 to-transparent' : 'right-0 justify-end bg-gradient-to-l from-white via-white/90 to-transparent')}>
      <span className="flex h-6 w-6 items-center justify-center rounded-full border border-line bg-white shadow-sm">
        <svg viewBox="0 0 20 20" className={clsx('h-3.5 w-3.5', side === 'left' && 'rotate-180')} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m8 5 5 5-5 5" /></svg>
      </span>
    </button>
  );
}

function TabButton({ t, on, onClick }: { t: Tab; on: boolean; onClick?: () => void }) {
  return (
    <button type="button" role="tab" aria-selected={on} onClick={onClick} title={t.title}
      className={clsx('relative flex h-11 shrink-0 items-center gap-1 whitespace-nowrap border-b-[3px] px-1.5 text-[13px] transition 2xl:gap-1.5 2xl:px-2.5 2xl:text-[14px]',
        on ? 'border-obsidian font-semibold text-ink' : 'border-transparent font-medium text-ink-mute hover:border-slate-300 hover:text-ink',
        !on && t.count === 0 && 'text-ink-faint')}>
      {t.dot && <span className={clsx('h-1.5 w-1.5 rounded-full', t.dot, !on && t.count === 0 && 'opacity-40')} />}
      {t.label}
      <span className={clsx('min-w-[1.25rem] rounded-full px-1.5 text-center text-[11px] font-semibold leading-[18px] tabular-nums',
        on ? 'bg-brand-lime text-brand-limeFg' : t.count ? 'bg-slate-100 text-ink-soft' : 'text-ink-faint')}>{t.count ?? '·'}</span>
    </button>
  );
}
