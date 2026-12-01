// The order list's filters: a popup of big, colour-coded tiles (a sheet from the bottom on phones). Choices are
// a draft until "Show N orders", and the button counts the matches live so you see the effect before applying.
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, clsx } from '../../components/ui.tsx';
import { api } from '../../lib/api.ts';

export type Filters = {
  status: string[]; payment_status: string[]; source: string[];
  order_type: string; courier: string; flagged: boolean; on_hold: boolean;
};
export const EMPTY: Filters = { status: [], payment_status: [], source: [], order_type: '', courier: '', flagged: false, on_hold: false };

type Opt = { value: string; label: string; hint?: string; icon: ReactNode; dot: string };

const STATUS: Opt[] = [
  { value: 'pending', label: 'New', hint: 'Placed, not yet confirmed', icon: '●', dot: 'bg-amber-400' },
  { value: 'confirmed', label: 'Confirmed', hint: 'Being packed or on the way', icon: '✓', dot: 'bg-sky-500' },
  { value: 'completed', label: 'Completed', hint: 'Delivered and settled', icon: '★', dot: 'bg-[#5DA70C]' },
  { value: 'cancelled', label: 'Cancelled', hint: 'Called off', icon: '✕', dot: 'bg-red-500' },
  { value: 'draft', label: 'Draft', hint: 'Not placed yet (e.g. AI drafts)', icon: '✎', dot: 'bg-slate-400' },
];
const PAYMENT: Opt[] = [
  { value: 'awaiting', label: 'COD due', hint: 'Money to collect', icon: '৳', dot: 'bg-amber-400' },
  { value: 'not_paid', label: 'Not paid', icon: '○', dot: 'bg-slate-400' },
  { value: 'partially_paid', label: 'Part paid', hint: 'Advance taken', icon: '◐', dot: 'bg-orange-400' },
  { value: 'paid', label: 'Paid', icon: '●', dot: 'bg-[#5DA70C]' },
  { value: 'refund_due', label: 'Refund due', hint: 'We owe the customer', icon: '↩', dot: 'bg-red-500' },
  { value: 'refunded', label: 'Refunded', icon: '↺', dot: 'bg-purple-500' },
  { value: 'partially_refunded', label: 'Part refunded', icon: '◑', dot: 'bg-purple-400' },
];
const SOURCE: Opt[] = [
  { value: 'website', label: 'Website', icon: '⌂', dot: 'bg-slate-700' },
  { value: 'webchat', label: 'Website chat', icon: '◍', dot: 'bg-teal-500' },
  { value: 'messenger', label: 'Messenger', icon: 'ⓜ', dot: 'bg-[#0A7CFF]' },
  { value: 'facebook', label: 'Facebook', icon: 'f', dot: 'bg-[#1877F2]' },
  { value: 'instagram', label: 'Instagram', icon: '◎', dot: 'bg-gradient-to-br from-[#F58529] via-[#DD2A7B] to-[#8134AF]' },
  { value: 'whatsapp', label: 'WhatsApp', icon: '✆', dot: 'bg-[#25D366]' },
  { value: 'tiktok', label: 'TikTok', icon: '♪', dot: 'bg-slate-900' },
  { value: 'phone', label: 'Phone', icon: '☎', dot: 'bg-indigo-500' },
  { value: 'walk_in', label: 'Walk-in', icon: '⚑', dot: 'bg-amber-600' },
  { value: 'other', label: 'Other', icon: '·', dot: 'bg-slate-400' },
];
const TYPE: Opt[] = [
  { value: 'ready_stock', label: 'Ready stock', hint: 'Off the shelf', icon: '▣', dot: 'bg-[#5DA70C]' },
  { value: 'pre_order', label: 'Pre-order', hint: 'Coming in later', icon: '◷', dot: 'bg-sky-500' },
  { value: 'custom', label: 'Custom', hint: 'Made to order', icon: '✂', dot: 'bg-purple-500' },
  { value: 'mixed', label: 'Mixed', hint: 'Ready stock + custom', icon: '◧', dot: 'bg-teal-500' },
];
const COURIER: Opt[] = [
  { value: 'steadfast', label: 'Steadfast', icon: 'S', dot: 'bg-[#0E9F6E]' },
  { value: 'redx', label: 'RedX', icon: 'R', dot: 'bg-[#E11D48]' },
  { value: 'pathao', label: 'Pathao', icon: 'P', dot: 'bg-[#EF4444]' },
  { value: 'manual', label: 'Own delivery', hint: 'No courier booked', icon: '⛟', dot: 'bg-slate-600' },
];
const ALL = { status: STATUS, payment_status: PAYMENT, source: SOURCE, order_type: TYPE, courier: COURIER };

// URL search params <-> Filters
export function readFilters(p: URLSearchParams): Filters {
  const list = (k: string) => (p.get(k) ?? '').split(',').filter(Boolean);
  return { status: list('status'), payment_status: list('payment_status'), source: list('source'), order_type: p.get('order_type') ?? '',
    courier: p.get('courier') ?? '', flagged: p.get('flagged') === 'true', on_hold: p.get('on_hold') === 'true' };
}
export function filterQuery(f: Filters): Record<string, string> {
  const q: Record<string, string> = {};
  for (const k of ['status', 'payment_status', 'source'] as const) if (f[k].length) q[k] = f[k].join(',');
  if (f.order_type) q.order_type = f.order_type;
  if (f.courier) q.courier = f.courier;
  if (f.flagged) q.flagged = 'true';
  if (f.on_hold) q.on_hold = 'true';
  return q;
}
export const FILTER_KEYS = ['status', 'payment_status', 'source', 'order_type', 'courier', 'flagged', 'on_hold'];
export const countFilters = (f: Filters) => f.status.length + f.payment_status.length + f.source.length + (f.order_type ? 1 : 0) + (f.courier ? 1 : 0) + (f.flagged ? 1 : 0) + (f.on_hold ? 1 : 0);

// One removable chip per active choice, for the row under the toolbar.
export function filterChips(f: Filters): { key: string; label: string; remove: (f: Filters) => Filters }[] {
  const chips: { key: string; label: string; remove: (f: Filters) => Filters }[] = [];
  for (const k of ['status', 'payment_status', 'source'] as const) {
    for (const v of f[k]) chips.push({ key: `${k}:${v}`, label: ALL[k].find((o) => o.value === v)?.label ?? v, remove: (x) => ({ ...x, [k]: x[k].filter((y) => y !== v) }) });
  }
  if (f.order_type) chips.push({ key: 'order_type', label: TYPE.find((o) => o.value === f.order_type)?.label ?? f.order_type, remove: (x) => ({ ...x, order_type: '' }) });
  if (f.courier) chips.push({ key: 'courier', label: COURIER.find((o) => o.value === f.courier)?.label ?? f.courier, remove: (x) => ({ ...x, courier: '' }) });
  if (f.flagged) chips.push({ key: 'flagged', label: 'Flagged', remove: (x) => ({ ...x, flagged: false }) });
  if (f.on_hold) chips.push({ key: 'on_hold', label: 'On hold', remove: (x) => ({ ...x, on_hold: false }) });
  return chips;
}

export const FilterIcon = () => (
  <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
    <path d="M3 5h14M6 10h8M8.5 15h3" />
  </svg>
);

export function FilterDialog({ open, value, base, onApply, onClose }: {
  open: boolean; value: Filters; base: Record<string, string>; // base: the search and dates the count must also respect
  onApply: (f: Filters) => void; onClose: () => void;
}) {
  const [f, setF] = useState<Filters>(value);
  // Start from the applied filters each time it opens; only then, so a re-render behind it never wipes the draft.
  const latest = useRef(value);
  latest.current = value;
  useEffect(() => { if (open) setF(latest.current); }, [open]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = ''; };
  }, [open, onClose]);
  const preview = useQuery({
    queryKey: ['orders', 'count', base, filterQuery(f)], enabled: open, placeholderData: (prev) => prev,
    queryFn: () => api<{ count: number }>('/admin/orders', { query: { ...base, ...filterQuery(f), limit: 1 } }),
  });
  if (!open) return null;

  const toggle = (k: 'status' | 'payment_status' | 'source', v: string) =>
    setF((x) => ({ ...x, [k]: x[k].includes(v) ? x[k].filter((y) => y !== v) : [...x[k], v] }));
  const n = preview.data?.count;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-obsidian/45 sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal aria-label="Filter orders"
        className="flex max-h-[88vh] w-full flex-col rounded-t-2xl bg-white shadow-2xl sm:max-h-[90vh] sm:max-w-3xl sm:rounded-2xl">
        <header className="flex items-center justify-between border-b border-line px-5 py-4">
          <div>
            <h3 className="text-base font-semibold">Filter orders</h3>
            <p className="text-xs text-ink-mute">Tap what you want to see. Pick several in a group to see any of them.</p>
          </div>
          <button onClick={onClose} className="rounded-lg p-1.5 text-ink-mute hover:bg-slate-100" aria-label="Close">✕</button>
        </header>

        <div className="flex-1 space-y-6 overflow-y-auto px-5 py-5">
          <Section title="Needs attention">
            <div className="grid gap-2 sm:grid-cols-2">
              <Tile big selected={f.flagged} onClick={() => setF({ ...f, flagged: !f.flagged })} o={{ value: 'flagged', label: 'Flagged', hint: 'Open follow-ups', icon: '⚑', dot: 'bg-red-500' }} />
              <Tile big selected={f.on_hold} onClick={() => setF({ ...f, on_hold: !f.on_hold })} o={{ value: 'on_hold', label: 'On hold', hint: 'Paused orders', icon: '⏸', dot: 'bg-amber-500' }} />
            </div>
          </Section>
          <Section title="Order status" any={!f.status.length} onAny={() => setF({ ...f, status: [] })}>
            <Grid>{STATUS.map((o) => <Tile key={o.value} o={o} selected={f.status.includes(o.value)} onClick={() => toggle('status', o.value)} />)}</Grid>
          </Section>
          <Section title="Payment" any={!f.payment_status.length} onAny={() => setF({ ...f, payment_status: [] })}>
            <Grid>{PAYMENT.map((o) => <Tile key={o.value} o={o} selected={f.payment_status.includes(o.value)} onClick={() => toggle('payment_status', o.value)} />)}</Grid>
          </Section>
          <Section title="Where it came from" any={!f.source.length} onAny={() => setF({ ...f, source: [] })}>
            <Grid>{SOURCE.map((o) => <Tile key={o.value} o={o} selected={f.source.includes(o.value)} onClick={() => toggle('source', o.value)} />)}</Grid>
          </Section>
          <div className="grid gap-6 lg:grid-cols-2">
            <Section title="Order type" any={!f.order_type} onAny={() => setF({ ...f, order_type: '' })}>
              <div className="grid gap-2">{TYPE.map((o) => <Tile key={o.value} o={o} radio selected={f.order_type === o.value} onClick={() => setF({ ...f, order_type: f.order_type === o.value ? '' : o.value })} />)}</div>
            </Section>
            <Section title="Courier" any={!f.courier} onAny={() => setF({ ...f, courier: '' })}>
              <div className="grid grid-cols-2 gap-2">{COURIER.map((o) => <Tile key={o.value} o={o} radio selected={f.courier === o.value} onClick={() => setF({ ...f, courier: f.courier === o.value ? '' : o.value })} />)}</div>
            </Section>
          </div>
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-line px-5 py-3">
          <Button variant="ghost" disabled={!countFilters(f)} onClick={() => setF(EMPTY)}>Clear all</Button>
          <Button variant="primary" className="min-w-[10rem]" loading={preview.isFetching && n === undefined} onClick={() => onApply(f)}>
            {n === undefined ? 'Show orders' : n === 0 ? 'No orders match' : `Show ${n} order${n === 1 ? '' : 's'}`}
          </Button>
        </footer>
      </div>
    </div>
  );
}

function Section({ title, any, onAny, children }: { title: string; any?: boolean; onAny?: () => void; children: ReactNode }) {
  return (
    <section>
      <div className="mb-2.5 flex items-center justify-between">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-mute">{title}</h4>
        {onAny && (any ? <span className="text-xs text-ink-faint">Any</span>
          : <button type="button" onClick={onAny} className="text-xs font-medium text-brand hover:underline">Reset</button>)}
      </div>
      {children}
    </section>
  );
}

const Grid = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{children}</div>;

function Tile({ o, selected, onClick, radio, big }: { o: Opt; selected: boolean; onClick: () => void; radio?: boolean; big?: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={selected}
      className={clsx('group relative flex items-center gap-2.5 rounded-xl border p-2.5 text-left transition sm:gap-3',
        big && 'p-3',
        selected ? 'border-brand bg-brand-soft ring-2 ring-brand-lime/40' : 'border-line bg-white hover:border-slate-300 hover:bg-slate-50')}>
      <span className={clsx('flex shrink-0 items-center justify-center rounded-lg text-sm font-bold text-white shadow-sm', big ? 'h-10 w-10 text-base' : 'h-8 w-8', o.dot)} aria-hidden>{o.icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium leading-snug text-ink">{o.label}</span>
        {o.hint && <span className="block text-xs leading-snug text-ink-mute">{o.hint}</span>}
      </span>
      <span className={clsx('flex h-5 w-5 shrink-0 items-center justify-center border text-[11px] font-bold transition', radio ? 'rounded-full' : 'rounded-md',
        selected ? 'border-brand bg-brand-lime text-brand-limeFg' : 'border-slate-300 bg-white text-transparent group-hover:border-slate-400')} aria-hidden>✓</span>
    </button>
  );
}
