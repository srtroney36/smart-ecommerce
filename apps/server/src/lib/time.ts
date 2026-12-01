// The shop's day is Dhaka's (UTC+6, no daylight saving): "today", "this month" and follow-up dates all mean
// Dhaka calendar days, whatever time zone the server runs in.
export const SHOP_OFFSET_MINUTES = 6 * 60;

// "YYYY-MM-DD" of the Dhaka calendar day an instant falls on.
export function shopDay(at: Date = new Date()): string {
  return new Date(at.getTime() + SHOP_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}

// The instant a Dhaka calendar day starts.
export function shopDayStart(day: string): Date {
  return new Date(`${day}T00:00:00+06:00`);
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// A [from, to) range of instants from optional "YYYY-MM-DD" bounds (inclusive days); defaults to the last 30 days.
export function dayRange(from?: string, to?: string, now = new Date()) {
  const today = shopDay(now);
  const f = from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : addDays(today, -29);
  const t = to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? to : today;
  return { from: shopDayStart(f), to: shopDayStart(addDays(t, 1)), fromDay: f, toDay: t };
}

export const minutesSince = (at: Date | string | null | undefined, now = new Date()) =>
  at ? Math.max(0, Math.floor((now.getTime() - new Date(at).getTime()) / 60_000)) : null;
