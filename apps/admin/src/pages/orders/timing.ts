// When the customer wants it delivered, in words, and how close the day is.
import { addDays, weekday } from '../../lib/dates.ts';
import { todayStr } from '../../lib/format.ts';

export type Timing = 'early' | 'later' | 'on_date';
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dayLabel = (d: string) => {
  const t = todayStr();
  if (d === t) return 'today';
  if (d === addDays(t, 1)) return 'tomorrow';
  return `${DAYS[weekday(d)]} ${Number(d.slice(8))} ${MON[Number(d.slice(5, 7)) - 1]}`;
};
// The badge: what, and how urgent (due: on or past the day; soon: tomorrow).
export function timingBadge(timing: string | null | undefined, date: string | null | undefined): { text: string; tone: 'due' | 'soon' | 'calm'; title: string } | null {
  if (!timing) return null;
  const t = todayStr();
  const tone = date && date <= t ? 'due' : date && date === addDays(t, 1) ? 'soon' : 'calm';
  if (timing === 'early') return { text: '⚡ Early delivery', tone: 'soon', title: 'Wanted as soon as possible: send it ahead of the rest' };
  if (timing === 'later') return { text: date ? `🕒 Later · from ${dayLabel(date)}` : '🕒 Later delivery', tone: date && date <= t ? 'due' : 'calm', title: date ? `Not before ${date}` : 'Not now: when they say' };
  const day = date ? dayLabel(date) : null;
  return { text: day === 'today' ? '📅 Today' : day === 'tomorrow' ? '📅 Tomorrow' : `📅 On ${day ?? 'a set day'}`, tone, title: date ? `Deliver on ${date}` : '' };
}
export const TIMING_TONE = { due: 'bg-orange-500 text-white', soon: 'bg-orange-100 text-orange-800', calm: 'bg-indigo-50 text-indigo-700' } as const;
