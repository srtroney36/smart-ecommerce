// Calendar maths on shop dates ('YYYY-MM-DD' strings, the shop's own day). Done in UTC so the browser's time zone
// never shifts a day.
import { todayStr } from './format.ts';

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const toDate = (s: string) => new Date(`${s}T00:00:00Z`);
const toStr = (d: Date) => d.toISOString().slice(0, 10);

export const addDays = (s: string, n: number) => { const d = toDate(s); d.setUTCDate(d.getUTCDate() + n); return toStr(d); };
export const startOfMonth = (s: string) => `${s.slice(0, 7)}-01`;
export const endOfMonth = (s: string) => { const d = toDate(startOfMonth(s)); d.setUTCMonth(d.getUTCMonth() + 1); d.setUTCDate(0); return toStr(d); };
export const addMonths = (s: string, n: number) => { const d = toDate(startOfMonth(s)); d.setUTCMonth(d.getUTCMonth() + n); return toStr(d); };
export const daysBetween = (a: string, b: string) => Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86400_000);
export const weekday = (s: string) => toDate(s).getUTCDay();
export const isDate = (s: string | null | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(toDate(s).getTime());

export const monthName = (s: string) => `${MONTHS[Number(s.slice(5, 7)) - 1]} ${s.slice(0, 4)}`;
const short = (s: string, year = true) => `${Number(s.slice(8))} ${MONTHS[Number(s.slice(5, 7)) - 1].slice(0, 3)}${year ? ` ${s.slice(0, 4)}` : ''}`;

export type Range = { from: string; to: string } | null; // null: all time

export const thisMonth = (): { from: string; to: string } => { const t = todayStr(); return { from: startOfMonth(t), to: endOfMonth(t) }; };

// A range that covers whole calendar months exactly (1st of one month to the last day of the same or a later one).
export const wholeMonths = (r: { from: string; to: string }) => r.from === startOfMonth(r.from) && r.to === endOfMonth(r.to);

export function rangeLabel(r: Range) {
  if (!r) return 'All time';
  if (wholeMonths(r) && r.from.slice(0, 7) === r.to.slice(0, 7)) return monthName(r.from);
  if (r.from === r.to) return short(r.from);
  if (wholeMonths(r) && r.from.slice(0, 4) === r.to.slice(0, 4) && r.from.slice(5, 7) === '01' && r.to.slice(5, 7) === '12') return `Year ${r.from.slice(0, 4)}`;
  return r.from.slice(0, 4) === r.to.slice(0, 4) ? `${short(r.from, false)} – ${short(r.to)}` : `${short(r.from)} – ${short(r.to)}`;
}

// The ‹ › arrows: whole months move by their own number of months, any other range by its own length.
export function shiftRange(r: { from: string; to: string }, dir: 1 | -1) {
  if (wholeMonths(r)) {
    const months = (Number(r.to.slice(0, 4)) - Number(r.from.slice(0, 4))) * 12 + Number(r.to.slice(5, 7)) - Number(r.from.slice(5, 7)) + 1;
    const from = addMonths(r.from, dir * months);
    return { from, to: endOfMonth(addMonths(from, months - 1)) };
  }
  const len = daysBetween(r.from, r.to) + 1;
  return { from: addDays(r.from, dir * len), to: addDays(r.to, dir * len) };
}

export function presets(): { label: string; range: Range }[] {
  const t = todayStr();
  const lastMonth = addMonths(t, -1);
  return [
    { label: 'Today', range: { from: t, to: t } },
    { label: 'Yesterday', range: { from: addDays(t, -1), to: addDays(t, -1) } },
    { label: 'Last 7 days', range: { from: addDays(t, -6), to: t } },
    { label: 'Last 30 days', range: { from: addDays(t, -29), to: t } },
    { label: 'This month', range: thisMonth() },
    { label: 'Last month', range: { from: lastMonth, to: endOfMonth(lastMonth) } },
    { label: 'Last 3 months', range: { from: addMonths(t, -2), to: endOfMonth(t) } },
    { label: 'This year', range: { from: `${t.slice(0, 4)}-01-01`, to: `${t.slice(0, 4)}-12-31` } },
    { label: 'All time', range: null },
  ];
}

// ---- Day / week / month / year periods (weeks run Monday to Sunday) ----

export type Unit = 'day' | 'week' | 'month' | 'year';
export const UNITS: { value: Unit; label: string }[] = [
  { value: 'day', label: 'Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }, { value: 'year', label: 'Year' },
];

// The period of this unit that contains the day.
export function periodOf(unit: Unit, d: string): { from: string; to: string } {
  if (unit === 'day') return { from: d, to: d };
  if (unit === 'week') { const from = addDays(d, -((weekday(d) + 6) % 7)); return { from, to: addDays(from, 6) }; }
  if (unit === 'month') return { from: startOfMonth(d), to: endOfMonth(d) };
  return { from: `${d.slice(0, 4)}-01-01`, to: `${d.slice(0, 4)}-12-31` };
}

// Which unit a range is exactly (null: a custom range, or all time).
export function unitOf(r: Range): Unit | null {
  if (!r) return null;
  for (const u of ['day', 'week', 'month', 'year'] as Unit[]) {
    const p = periodOf(u, r.from);
    if (p.from === r.from && p.to === r.to) return u;
  }
  return null;
}

// Switching unit keeps you near what you were looking at: today if it's in view, else the start of the view.
export function switchUnit(unit: Unit, r: Range) {
  const t = todayStr();
  return periodOf(unit, !r || (t >= r.from && t <= r.to) ? t : r.from);
}

// Labels that say which period it is in words people use: "Today", "This week · 30 Nov – 6 Dec".
export function periodLabel(r: Range) {
  const u = unitOf(r);
  if (!r || !u) return rangeLabel(r);
  const t = todayStr();
  const now = periodOf(u, t);
  const current = now.from === r.from;
  const previous = periodOf(u, addDays(now.from, -1)).from === r.from;
  if (u === 'day') return current ? `Today · ${rangeLabel(r)}` : previous ? `Yesterday · ${rangeLabel(r)}` : rangeLabel(r);
  if (u === 'week') return `${current ? 'This week' : previous ? 'Last week' : 'Week'} · ${rangeLabel(r)}`;
  if (u === 'year') return r.from.slice(0, 4);
  return rangeLabel(r);
}
