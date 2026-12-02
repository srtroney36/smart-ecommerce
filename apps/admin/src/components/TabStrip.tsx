// A row of tabs that never hides one off the edge: as many as fit show, the rest go in a "More ▾" menu at the end.
// The open tab always shows (it takes the last place in the row when it would otherwise be in the menu).
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clsx } from './ui.tsx';

export type Tab = { value: string; label: string; count?: number | null; dot?: string | null; title?: string };

const MORE_WIDTH = 44; // room kept for the arrow

export function TabStrip({ tabs, value, onChange }: { tabs: Tab[]; value: string; onChange: (v: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(tabs.length);
  const [open, setOpen] = useState(false);

  // How many tabs fit: measured from an invisible copy of the whole row.
  const recount = () => {
    const width = box.current?.clientWidth ?? 0;
    const widths = [...(measure.current?.children ?? [])].map((c) => (c as HTMLElement).offsetWidth);
    const total = widths.reduce((a, b) => a + b, 0);
    if (total <= width) { setFit(widths.length); return; }
    let used = 0, n = 0;
    while (n < widths.length && used + widths[n] <= width - MORE_WIDTH) used += widths[n++];
    setFit(Math.max(1, n));
  };
  useLayoutEffect(recount);
  useEffect(() => {
    const ro = new ResizeObserver(recount);
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const activeAt = tabs.findIndex((t) => t.value === value);
  let shown = tabs.slice(0, fit);
  if (fit < tabs.length && activeAt >= fit) shown = [...tabs.slice(0, Math.max(0, fit - 1)), tabs[activeAt]];
  const rest = tabs.filter((t) => !shown.includes(t));
  const restCount = rest.reduce((n, t) => n + (t.count ?? 0), 0);

  return (
    <div ref={box} className="relative -mb-px flex min-w-0 flex-1">
      {/* the invisible copy used for measuring */}
      <div ref={measure} aria-hidden className="pointer-events-none invisible absolute left-0 top-0 flex">{tabs.map((t) => <TabButton key={t.value} t={t} on={false} />)}</div>
      <div role="tablist" aria-label="Stages" className="flex min-w-0">
        {shown.map((t) => <TabButton key={t.value} t={t} on={t.value === value} onClick={() => onChange(t.value)} />)}
      </div>
      {rest.length > 0 && (
        <div className="relative">
          <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} aria-label={`${rest.length} more stages`}
            title={`${rest.length} more: ${rest.map((t) => `${t.label} ${t.count ?? 0}`).join(', ')}`}
            className={clsx('relative flex h-12 w-10 items-center justify-center rounded-md border-b-[3px] border-transparent transition', open ? 'text-ink' : 'text-ink-mute hover:bg-slate-50 hover:text-ink')}>
            <svg viewBox="0 0 20 20" className={clsx('h-[18px] w-[18px] transition-transform', open && 'rotate-180')} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 8 4 4 4-4" /></svg>
            {restCount > 0 && <span className="absolute right-1.5 top-3 h-1.5 w-1.5 rounded-full bg-brand-lime" aria-hidden />}
          </button>
          {open && (
            <div role="menu" className="absolute right-0 top-full z-30 mt-1 w-56 overflow-hidden rounded-xl border border-line bg-white py-1 shadow-xl">
              {rest.map((t) => (
                <button key={t.value} type="button" role="menuitem" title={t.title} onClick={() => { setOpen(false); onChange(t.value); }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-[15px] text-ink-soft hover:bg-slate-50 hover:text-ink">
                  {t.dot && <span className={clsx('h-2 w-2 rounded-full', t.dot, !t.count && 'opacity-40')} />}
                  <span className="flex-1">{t.label}</span>
                  <span className={clsx('min-w-[1.375rem] rounded-full px-1.5 py-px text-center text-xs font-semibold tabular-nums', t.count ? 'bg-slate-100 text-ink-soft' : 'text-ink-faint')}>{t.count ?? '·'}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function TabButton({ t, on, onClick }: { t: Tab; on: boolean; onClick?: () => void }) {
  return (
    <button type="button" role="tab" aria-selected={on} onClick={onClick} title={t.title}
      className={clsx('relative flex h-12 shrink-0 items-center gap-2 whitespace-nowrap border-b-[3px] px-3 text-[15px] transition',
        on ? 'border-obsidian font-semibold text-ink' : 'border-transparent font-medium text-ink-mute hover:border-slate-300 hover:text-ink',
        !on && t.count === 0 && 'text-ink-faint')}>
      {t.dot && <span className={clsx('h-2 w-2 rounded-full', t.dot, !on && t.count === 0 && 'opacity-40')} />}
      {t.label}
      <span className={clsx('min-w-[1.5rem] rounded-full px-1.5 py-px text-center text-xs font-semibold tabular-nums',
        on ? 'bg-brand-lime text-brand-limeFg' : t.count ? 'bg-slate-100 text-ink-soft' : 'text-ink-faint')}>{t.count ?? '·'}</span>
    </button>
  );
}
