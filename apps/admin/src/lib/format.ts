export const taka = (n: number | string | null | undefined) =>
  n === null || n === undefined || n === '' ? '—' : `৳${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export const num = (n: number | null | undefined) => (n === null || n === undefined ? '—' : Number(n).toLocaleString('en-IN'));

export function ago(at: string | Date | null | undefined) {
  if (!at) return '—';
  const s = Math.max(0, (Date.now() - new Date(at).getTime()) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d ago`;
  return new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export const waited = (minutes: number | null | undefined) =>
  minutes === null || minutes === undefined ? '' : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;

export const dateTime = (at: string | Date | null | undefined) =>
  at ? new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';

export const day = (at: string | Date | null | undefined) => (at ? new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

export const label = (s: string | null | undefined) => (s ? s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '—');

export const todayStr = () => new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
