// [Day | Week | Month | Year]  ‹ December 2026 ›  [calendar]: pick the size of the period, step through periods
// with the arrows, or open the calendar to pick any range (or a preset like "Last 7 days").
import { useEffect, useRef, useState } from 'react';
import { todayStr } from '../lib/format.ts';
import { MONTHS, UNITS, addDays, addMonths, endOfMonth, monthName, periodLabel, presets, rangeLabel, shiftRange, startOfMonth, switchUnit, unitOf, weekday, type Range } from '../lib/dates.ts';
import { Button, clsx } from './ui.tsx';

const same = (a: Range, b: Range) => (a === null || b === null ? a === b : a.from === b.from && a.to === b.to);

// The unit switch beside the navigator. A custom range (or all time) lights none of them.
export function UnitSwitch({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  const unit = unitOf(value);
  return (
    <div role="group" aria-label="Period" className="flex h-8 items-stretch rounded-lg bg-white/[0.05] p-0.5">
      {UNITS.map((u) => (
        <button key={u.value} type="button" aria-pressed={unit === u.value} onClick={() => onChange(switchUnit(u.value, value))}
          className={clsx('w-11 rounded-md text-center text-[13px] transition 2xl:w-[3.25rem]', unit === u.value ? 'bg-white/[0.14] font-semibold text-zinc-100' : 'text-zinc-500 hover:text-zinc-200')}>
          {u.label}
        </button>
      ))}
    </div>
  );
}

export function DateRangeNav({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('keydown', key); };
  }, [open]);

  const arrow = 'flex h-full w-7 items-center justify-center text-zinc-400 transition hover:bg-white/10 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-30';
  return (
    <div ref={box} className="relative flex items-stretch gap-2">
      <div className="flex h-8 items-stretch overflow-hidden rounded-lg border border-white/[0.07] bg-white/[0.04]">
        <button type="button" className={arrow} disabled={!value} onClick={() => value && onChange(shiftRange(value, -1))} aria-label="Previous period">‹</button>
        <button type="button" onClick={() => setOpen((o) => !o)}
          title={periodLabel(value)} className="w-44 truncate whitespace-nowrap border-x border-white/[0.07] px-2 text-center text-[13px] font-medium tabular-nums text-zinc-200 transition hover:bg-white/10 2xl:w-[13.5rem]">
          {/* "This week · 30 Nov – 6 Dec": the word part only on wide screens, so the box can stay one fixed size */}
          {periodLabel(value).includes(' · ')
            ? <><span className="hidden 2xl:inline">{periodLabel(value).split(' · ')[0]} · </span>{periodLabel(value).split(' · ').slice(1).join(' · ')}</>
            : periodLabel(value)}
        </button>
        <button type="button" className={arrow} disabled={!value} onClick={() => value && onChange(shiftRange(value, 1))} aria-label="Next period">›</button>
      </div>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-label="Pick dates" aria-expanded={open}
        className={clsx('flex h-8 w-8 items-center justify-center rounded-lg border transition',
          open ? 'border-brand-lime/60 bg-brand-lime/15 text-brand-onDark' : 'border-white/[0.07] bg-white/[0.04] text-zinc-400 hover:bg-white/10 hover:text-zinc-100')}>
        <CalendarIcon />
      </button>
      {open && <RangePicker value={value} onApply={(r) => { onChange(r); setOpen(false); }} onCancel={() => setOpen(false)} />}
    </div>
  );
}

const CalendarIcon = () => (
  <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
    <rect x="3" y="4.5" width="14" height="12.5" rx="2" /><path d="M3 8.5h14M7 2.5v4M13 2.5v4" strokeLinecap="round" />
  </svg>
);

function RangePicker({ value, onApply, onCancel }: { value: Range; onApply: (r: Range) => void; onCancel: () => void }) {
  const today = todayStr();
  const [draft, setDraft] = useState<Range>(value);
  const [anchor, setAnchor] = useState<string | null>(null); // first click of a new range, waiting for the second
  const [hover, setHover] = useState<string | null>(null);
  const [month, setMonth] = useState(() => addMonths(value?.to ?? today, -1)); // left of the two months shown

  const pick = (d: string) => {
    if (!anchor) { setAnchor(d); setDraft({ from: d, to: d }); return; }
    setDraft(d < anchor ? { from: d, to: anchor } : { from: anchor, to: d });
    setAnchor(null);
  };
  // While choosing the end, show the range up to the hovered day.
  const shown: Range = anchor && hover ? (hover < anchor ? { from: hover, to: anchor } : { from: anchor, to: hover }) : draft;

  return (
    <div className="absolute right-0 top-full z-30 mt-2 flex w-[min(92vw,640px)] flex-col overflow-hidden rounded-xl border border-line bg-white text-ink shadow-xl sm:flex-row max-sm:fixed max-sm:inset-x-3 max-sm:top-20 max-sm:w-auto">
      <div className="flex gap-1 overflow-x-auto border-b border-line bg-slate-50 p-2 sm:w-40 sm:flex-col sm:border-b-0 sm:border-r">
        {presets().map((p) => (
          <button key={p.label} type="button" onClick={() => { setDraft(p.range); setAnchor(null); if (p.range) setMonth(addMonths(p.range.to, -1)); }}
            className={clsx('whitespace-nowrap rounded-lg px-3 py-1.5 text-left text-sm transition',
              same(draft, p.range) && !anchor ? 'bg-brand-lime font-semibold text-brand-limeFg' : 'text-ink-soft hover:bg-white hover:text-ink')}>
            {p.label}
          </button>
        ))}
      </div>
      <div className="flex-1 p-3">
        <div className="mb-2 flex items-center justify-between">
          <button type="button" onClick={() => setMonth(addMonths(month, -1))} className="rounded-lg px-2.5 py-1 text-ink-soft hover:bg-slate-100" aria-label="Earlier months">‹</button>
          <span className="text-xs text-ink-mute">{anchor ? 'Now pick the last day' : 'Pick the first day'}</span>
          <button type="button" onClick={() => setMonth(addMonths(month, 1))} className="rounded-lg px-2.5 py-1 text-ink-soft hover:bg-slate-100" aria-label="Later months">›</button>
        </div>
        <div className="grid gap-4 sm:grid-cols-2" onMouseLeave={() => setHover(null)}>
          {/* Phones show one month: the right-hand one, which holds the range's end (usually the current month). */}
          <div className="max-sm:hidden"><MonthGrid month={month} range={shown} today={today} onPick={pick} onHover={setHover} /></div>
          <MonthGrid month={addMonths(month, 1)} range={shown} today={today} onPick={pick} onHover={setHover} />
        </div>
        <div className="mt-3 flex items-center justify-between gap-2 border-t border-line pt-3">
          <span className="truncate text-sm font-medium">{rangeLabel(shown)}</span>
          <span className="flex gap-2">
            <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
            <Button size="sm" variant="primary" disabled={!!anchor} onClick={() => onApply(draft)}>Apply</Button>
          </span>
        </div>
      </div>
    </div>
  );
}

function MonthGrid({ month, range, today, onPick, onHover }: { month: string; range: Range; today: string; onPick: (d: string) => void; onHover: (d: string) => void }) {
  const first = startOfMonth(month);
  const lead = (weekday(first) + 6) % 7; // weeks start on Monday
  const days = Number(endOfMonth(month).slice(8));
  return (
    <div>
      <div className="mb-1 text-center text-sm font-semibold">{monthName(first)}</div>
      <div className="grid grid-cols-7 text-center text-[11px] font-medium uppercase text-ink-faint">
        {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => <span key={d} className="py-1">{d}</span>)}
      </div>
      <div className="grid grid-cols-7">
        {Array.from({ length: lead }, (_, i) => <span key={`b${i}`} />)}
        {Array.from({ length: days }, (_, i) => {
          const d = addDays(first, i);
          const inRange = !!range && d >= range.from && d <= range.to;
          const edge = !!range && (d === range.from || d === range.to);
          return (
            <button key={d} type="button" onClick={() => onPick(d)} onMouseEnter={() => onHover(d)}
              aria-label={`${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`} aria-pressed={inRange}
              className={clsx('relative my-0.5 h-8 text-sm tabular-nums transition',
                inRange && !edge && 'bg-brand-soft text-brand-dark',
                edge ? 'rounded-lg bg-brand-lime font-semibold text-brand-limeFg' : !inRange && 'rounded-lg hover:bg-slate-100',
                d === today && !edge && 'font-bold text-brand underline decoration-2 underline-offset-4')}>
              {Number(d.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}
