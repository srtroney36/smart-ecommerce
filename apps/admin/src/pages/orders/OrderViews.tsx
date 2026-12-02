// The two ways to look at a list of orders: a list with aligned columns (a two-line row on narrower screens), or a
// grid of cards. Both show the same things in the same order: who, what, where it stands, how much.
import { createContext, useContext, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FitGrid } from '../../components/FitGrid.tsx';
import { channelOf } from '../../components/status.tsx';
import { clsx } from '../../components/ui.tsx';
import { ago, dateTime, label, taka, waited } from '../../lib/format.ts';
import { describeEvent, STAGE_NAME } from './events.ts';
import { TIMING_TONE, timingBadge } from './timing.ts';
import type { IssueSolved, OrderCard } from './shared.tsx';

// ---------------------------------------------------------------- the view switch (remembered on this computer)

export type View = 'list' | 'cards';
export function useOrderView(): [View, (v: View) => void] {
  const [view, setView] = useState<View>(() => (localStorage.getItem('orders.view') === 'cards' ? 'cards' : 'list'));
  useEffect(() => { localStorage.setItem('orders.view', view); }, [view]);
  return [view, setView];
}

// Card view's columns: 3, 4 or 5 across (clicking the grid button again cycles them). It starts at 4 on a laptop
// and 5 on a big screen, and is remembered on this computer.
export type CardCols = 3 | 4 | 5;
export function useCardCols(): [CardCols, () => void] {
  const [cols, setCols] = useState<CardCols>(() => {
    const saved = Number(localStorage.getItem('orders.cardCols'));
    return saved === 3 || saved === 4 || saved === 5 ? saved : window.innerWidth >= 1800 ? 5 : 4;
  });
  useEffect(() => { localStorage.setItem('orders.cardCols', String(cols)); }, [cols]);
  return [cols, () => setCols((c) => (c === 5 ? 3 : ((c + 1) as CardCols)))];
}

// ---------------------------------------------------------------- which list columns show (remembered on this computer)

export const OPTIONAL_COLUMNS: { key: string; label: string; only?: string }[] = [
  { key: 'channel', label: 'Channel & taken by' }, { key: 'customer', label: 'Customer' }, { key: 'items', label: 'Items' }, { key: 'notes', label: 'Notes & badges' },
  { key: 'consignment', label: 'Consignment', only: 'courier tabs' }, { key: 'status', label: 'Status', only: 'All tab' }, { key: 'amount', label: 'Amount' },
];
export function useColumns(): [Set<string>, (key: string) => void] {
  const [hidden, setHidden] = useState<Set<string>>(() => {
    try { const v = JSON.parse(localStorage.getItem('orders.hiddenColumns') ?? 'null'); return new Set(Array.isArray(v) ? v : ['channel', 'status']); } catch { return new Set(['channel', 'status']); }
  });
  useEffect(() => { localStorage.setItem('orders.hiddenColumns', JSON.stringify([...hidden])); }, [hidden]);
  return [hidden, (key) => setHidden((h) => { const n = new Set(h); if (n.has(key)) n.delete(key); else n.add(key); return n; })];
}

// Always in the bar (so nothing shifts); greyed out in card view, where there are no columns.
export function ColumnsMenu({ hidden, onToggle, stage, disabled }: { hidden: Set<string>; onToggle: (key: string) => void; stage: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: globalThis.MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const shown = OPTIONAL_COLUMNS.filter((c) => !hidden.has(c.key)).length;
  return (
    <div ref={box} className="relative">
      <button type="button" onClick={() => setOpen((v) => !v)} disabled={disabled} aria-expanded={open}
        title={disabled ? 'Columns (in list view)' : 'Show or hide columns'} aria-label="Columns"
        className={clsx('flex h-8 w-8 items-center justify-center rounded-lg transition disabled:cursor-not-allowed disabled:opacity-30', open ? 'bg-white/15 text-zinc-100' : 'text-zinc-400 enabled:hover:bg-white/10 enabled:hover:text-zinc-200')}>
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden><rect x="3" y="3.5" width="14" height="13" rx="2" /><path d="M8 3.5v13M12.5 3.5v13" /></svg>
      </button>
      {open && !disabled && (
        <div className="absolute right-0 top-full z-30 mt-1.5 w-60 rounded-xl border border-line bg-white p-2 text-ink shadow-xl">
          <div className="px-2 pb-1.5 pt-1 text-[11px] font-semibold uppercase tracking-wider text-ink-mute">Columns · {shown} of {OPTIONAL_COLUMNS.length}</div>
          {OPTIONAL_COLUMNS.map((c) => (
            <label key={c.key} className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm hover:bg-slate-50">
              <input type="checkbox" className="h-4 w-4 accent-brand" checked={!hidden.has(c.key)} onChange={() => onToggle(c.key)} />
              <span className="flex-1">{c.label}</span>
              {c.only && <span className={clsx('text-[11px]', (c.key === 'status' ? stage === 'all' : ['courier_booked', 'in_transit', 'delivered', 'returning', 'settled'].includes(stage)) ? 'text-ink-faint' : 'text-amber-700')}>{c.only}</span>}
            </label>
          ))}
          <div className="mt-1 border-t border-line px-2 pt-1.5 text-[11px] text-ink-faint">Order and Action always show.</div>
        </div>
      )}
    </div>
  );
}

export function ViewSwitch({ value, onChange, cols, onCycle }: { value: View; onChange: (v: View) => void; cols?: CardCols; onCycle?: () => void }) {
  const btn = (v: View, title: string, icon: ReactNode) => {
    const cycling = v === 'cards' && value === 'cards' && !!onCycle;
    return (
      <button type="button" aria-label={title} aria-pressed={value === v} onClick={() => (cycling ? onCycle!() : onChange(v))}
        title={v === 'cards' && cols ? (cycling ? `${cols} columns: click for ${cols === 5 ? 3 : cols + 1}` : `Card view (${cols} columns)`) : title}
        className={clsx('relative flex w-7 items-center justify-center rounded-md transition', value === v ? 'bg-white/[0.14] text-zinc-100' : 'text-zinc-500 hover:text-zinc-200')}>
        {icon}
        {v === 'cards' && value === 'cards' && cols && <span className="absolute -right-1 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-brand-lime px-0.5 text-[9px] font-bold leading-none text-brand-limeFg">{cols}</span>}
      </button>
    );
  };
  return (
    <div role="group" aria-label="View" className="flex h-8 items-stretch gap-0.5 rounded-lg bg-white/[0.05] p-0.5">
      {btn('list', 'List view', <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="M7 5h10M7 10h10M7 15h10M3 5h.01M3 10h.01M3 15h.01" /></svg>)}
      {btn('cards', 'Card view', <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><rect x="3" y="3" width="6" height="6" rx="1.2" /><rect x="11" y="3" width="6" height="6" rx="1.2" /><rect x="3" y="11" width="6" height="6" rx="1.2" /><rect x="11" y="11" width="6" height="6" rx="1.2" /></svg>)}
    </div>
  );
}

// ---------------------------------------------------------------- small pieces

// One colour per stage, used by the stage pills on the tabs and the status on each order.
export const STAGE_STYLE: Record<string, { label: string; pill: string; dot: string }> = {
  flagged: { label: 'Flagged', pill: 'bg-red-50 text-red-700', dot: 'bg-red-500' },
  to_confirm: { label: 'To confirm', pill: 'bg-amber-50 text-amber-800', dot: 'bg-amber-400' },
  in_production: { label: 'In production', pill: 'bg-purple-50 text-purple-700', dot: 'bg-purple-500' },
  to_pack: { label: 'To pack', pill: 'bg-sky-50 text-sky-800', dot: 'bg-sky-500' },
  to_ship: { label: 'Packed', pill: 'bg-slate-100 text-slate-700', dot: 'bg-slate-500' },
  courier_booked: { label: 'Courier booked', pill: 'bg-indigo-50 text-indigo-700', dot: 'bg-indigo-500' },
  in_transit: { label: 'In transit', pill: 'bg-blue-50 text-blue-700', dot: 'bg-blue-500' },
  delivered: { label: 'Delivered', pill: 'bg-[#EAF9D6] text-[#2F5B06]', dot: 'bg-[#5DA70C]' },
  returning: { label: 'Coming back', pill: 'bg-rose-50 text-rose-700', dot: 'bg-rose-500' },
  settled: { label: 'Settled', pill: 'bg-emerald-50 text-emerald-800', dot: 'bg-emerald-600' },
  completed: { label: 'Completed', pill: 'bg-slate-100 text-slate-700', dot: 'bg-slate-400' },
  cancelled: { label: 'Cancelled', pill: 'bg-red-50 text-red-700', dot: 'bg-red-500' },
};
const ACTIVE = ['to_confirm', 'in_production', 'to_pack', 'to_ship', 'courier_booked', 'in_transit', 'delivered', 'returning'];
const styleOf = (o: Pick<OrderCard, 'stage' | 'status'>) => STAGE_STYLE[o.stage === 'closed' ? (o.status === 'cancelled' ? 'cancelled' : 'completed') : o.stage] ?? STAGE_STYLE.completed;

export function StagePill({ o }: { o: Pick<OrderCard, 'stage' | 'status'> }) {
  const s = styleOf(o);
  return <span className={clsx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium', s.pill)}><span className={clsx('h-1.5 w-1.5 rounded-full', s.dot)} />{s.label}</span>;
}

// Payment as a word in colour (calmer than another badge next to the total).
const PAY: Record<string, [string, string]> = {
  awaiting: ['Awaiting payment', 'text-amber-700'], not_paid: ['Not paid', 'text-ink-mute'], partially_paid: ['Part paid', 'text-orange-600'], paid: ['Paid', 'text-[#3F7A0A]'],
  refund_due: ['Refund due', 'text-red-600'], refunded: ['Refunded', 'text-purple-600'], partially_refunded: ['Part refunded', 'text-purple-600'],
};
function PayLine({ o }: { o: OrderCard }) {
  const [text, cls] = o.payment_status === 'awaiting' && o.payment_method === 'cod' ? ['COD due', 'text-amber-700'] : PAY[o.payment_status] ?? [label(o.payment_status), 'text-ink-mute'];
  return <span className={clsx('text-xs font-medium', cls)}>{text}</span>;
}

// When it was placed, always as day, date and time: "Tue, 1 Dec · 15:05" (with the year when it isn't this one).
function placed(at: string) {
  const d = new Date(at);
  const date = d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
  return `${date} · ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}
// How long ago, in words: "just now", "25 minutes ago", "5 hours ago", "1 day ago", "5 days ago".
function ago2(minutes: number) {
  if (minutes < 1) return 'just now';
  const [n, unit] = minutes < 60 ? [minutes, 'minute'] : minutes < 1440 ? [Math.floor(minutes / 60), 'hour'] : [Math.floor(minutes / 1440), 'day'];
  return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
}
// Who took the order: a staff member's first name ("Admin" when they have none), the AI, or the customer themself.
export function takenBy(o: Pick<OrderCard, 'created_via' | 'created_by_name'>) {
  if (o.created_via === 'ai') return 'AI agent';
  if (o.created_via === 'customer') return 'Customer';
  return o.created_by_name?.trim().split(/\s+/)[0] || 'Admin';
}
const waitingMinutes = (o: OrderCard) => (ACTIVE.includes(o.stage) && o.waiting_since ? Math.max(0, Math.floor((Date.now() - new Date(o.waiting_since).getTime()) / 60_000)) : null);
const place = (o: OrderCard) => [o.shipping_area, o.shipping_district].filter(Boolean).join(', ');
const fullAddress = (o: OrderCard) => [o.shipping_address, o.shipping_area, o.shipping_district].filter(Boolean).join(', ');
const stop = (e: MouseEvent) => { e.stopPropagation(); };

// When and where from, in the same quiet type: "Today, 12:10" over "♪ TikTok".
function When({ o }: { o: OrderCard }) {
  return <span className="block truncate text-xs text-ink-mute" title={new Date(o.placed_at).toLocaleString('en-GB')}>{placed(o.placed_at)}</span>;
}

// Where the order came from and who took it.
function Source({ o, inline }: { o: OrderCard; inline?: boolean }) {
  const ch = channelOf(o.source);
  const by = takenBy(o);
  if (inline) return <span className="block truncate text-xs text-ink-mute"><span aria-hidden>{ch.icon}</span> {ch.label} · by {by}</span>;
  return (
    <span className="block min-w-0">
      <span className="block truncate text-[13px] text-ink-soft"><span aria-hidden className="text-ink-mute">{ch.icon}</span> {ch.label}</span>
      <span className="block truncate text-xs text-ink-mute" title={o.created_via === 'staff' && o.created_by_name ? `Taken by ${o.created_by_name}` : undefined}>by {by}</span>
    </span>
  );
}

// How long it has waited in its stage, coloured as it gets old: under a day, up to three days, longer.
function Waiting({ o }: { o: OrderCard }) {
  const m = waitingMinutes(o);
  if (m === null) return null;
  const tone = m < 1440 ? 'bg-sky-50 text-sky-800' : m < 4320 ? 'bg-amber-50 text-amber-800' : 'bg-red-50 text-red-700';
  return (
    <span className={clsx('inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-semibold', tone)}
      title={`In this stage since ${new Date(o.waiting_since!).toLocaleString('en-GB')}`}>
      <svg viewBox="0 0 20 20" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="10" cy="10" r="7" /><path d="M10 6v4l2.5 1.5" /></svg>
      {ago2(m)}
    </span>
  );
}

// Notes & badges: what's special about an order, in words. Badges first (flags, on hold, coming back, an exchange,
// stock, its kind, the AI), then the notes behind them (why it's on hold, what the flag says, the customer's note).
const KIND_NAME: Record<string, string> = { pre_order: 'Pre-order', custom: 'Custom', mixed: 'Mixed' };
const RETURN_WHY: Record<string, string> = { wrong_item: 'wrong product', damaged: 'damaged', unwanted: 'customer return', exchange: 'exchange' };
type Badge = { text: string; cls: string; title?: string };
const OLD_GOODS = { coming: "The old one isn't back yet", back: 'The old one is back', kept: 'The old one stays with the customer' } as const;
// "Wrong item · Resolved: called back · by Rafi, 3 Dec 14:20"
export const solvedTitle = (x: IssueSolved) => [label(x.type), x.note, [x.by && `by ${x.by}`, x.at && new Date(x.at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
function badgesOf(o: OrderCard): Badge[] {
  const b: Badge[] = [];
  for (const f of o.open_flags) b.push({ text: `⚑ ${label(f.type)}`, cls: 'bg-red-100 text-red-700', title: f.follow_up_on ? `Follow up ${f.follow_up_on}` : undefined });
  if (o.on_hold) b.push({ text: '⏸ On hold', cls: 'bg-red-600 text-white' });
  if (o.issue_solved) b.push({ text: '✓ Issue solved', cls: 'bg-[#EAF9D6] text-[#2F5B06]', title: solvedTitle(o.issue_solved) });
  const tb = o.status !== 'completed' && o.status !== 'cancelled' && !['delivered', 'settled', 'closed'].includes(o.stage) ? timingBadge(o.delivery_timing, o.delivery_date) : null;
  if (tb) b.push({ text: tb.text, cls: TIMING_TONE[tb.tone], title: tb.title });
  for (const r of o.open_returns ?? []) b.push({ text: `↩ Coming back · ${r.units}`, cls: 'bg-teal-50 text-teal-700', title: `${r.units} unit${r.units > 1 ? 's' : ''} coming back` });
  if (o.parcels.some((p) => p.status === 'returning')) b.push({ text: '↩ Parcel coming back', cls: 'bg-teal-50 text-teal-700', title: 'Not delivered: on its way back to us' });
  if (o.replaces_display_id) b.push({ text: `⇄ Exchange for #${o.replaces_display_id}`, cls: 'bg-sky-50 text-sky-700' });
  else if (o.replaced_by_display_id) b.push({ text: `⇄ Replacement #${o.replaced_by_display_id}`, cls: 'bg-sky-50 text-sky-700' });
  if (o.unallocated > 0) b.push(o.stock_in ? { text: '◆ Stock in, allocate', cls: 'bg-[#EAF9D6] text-[#2F5B06]' } : { text: '◇ Needs stock', cls: 'bg-amber-50 text-amber-800' });
  if (KIND_NAME[o.order_type]) b.push({ text: KIND_NAME[o.order_type], cls: 'bg-purple-50 text-purple-700' });
  if (o.created_via === 'ai') b.push({ text: '✦ AI order', cls: 'bg-brand-soft text-brand-dark' });
  return b;
}
// Red: on hold, or flagged and not resolved yet.
const alarm = (o: OrderCard) => o.on_hold || (o.open_flags.length > 0 && o.status !== 'cancelled');
// What the list does for a flagged order (open the resolve center, and receive goods coming back), from the page.
export const OrderActsCtx = createContext<{ resolve?: (o: OrderCard) => void; receive?: (o: OrderCard) => void }>({});
// A flagged order's Resolve, right where it says it's flagged (and a Received button where something is coming back).
function IssueButtons({ o }: { o: OrderCard }) {
  const acts = useContext(OrderActsCtx);
  const flagged = o.open_flags.length > 0 && o.status !== 'cancelled';
  const back = o.parcels.some((p) => p.status === 'returning') || (o.open_returns ?? []).length > 0;
  if (!(flagged && acts.resolve) && !(back && acts.receive)) return null;
  return (
    <span className="flex flex-wrap gap-1 pt-0.5">
      {flagged && acts.resolve && <button type="button" onClick={(e) => { e.stopPropagation(); acts.resolve!(o); }}
        className="rounded-md bg-red-600 px-2 py-0.5 text-[11px] font-semibold text-white shadow-sm transition hover:bg-red-700">⚑ Resolve</button>}
      {back && acts.receive && <button type="button" onClick={(e) => { e.stopPropagation(); acts.receive!(o); }}
        className="rounded-md bg-teal-600 px-2 py-0.5 text-[11px] font-semibold text-white shadow-sm transition hover:bg-teal-700">↩ Received…</button>}
    </span>
  );
}
function Notes({ o, empty = true, buttons = true }: { o: OrderCard; empty?: boolean; buttons?: boolean }) {
  const b = badgesOf(o);
  const lines: { text: string; cls: string }[] = [];
  if (o.on_hold && o.hold_reason) lines.push({ text: o.hold_reason, cls: 'font-medium text-red-700' });
  for (const f of o.open_flags) if (f.note) lines.push({ text: `⚑ ${f.note}`, cls: 'text-red-700' });
  if (o.issue_solved) lines.push({ text: `✓ ${label(o.issue_solved.type)}${o.issue_solved.note ? `: ${o.issue_solved.note}` : ''}`, cls: 'text-[#2F5B06]' });
  for (const r of o.open_returns ?? []) {
    const bits = [RETURN_WHY[r.kind], r.write_off && 'to write off', r.replacement_display_id && `replacement #${r.replacement_display_id} sent`, Number(r.refund_amount) > 0 && `${taka(Number(r.refund_amount))} back when it arrives`].filter(Boolean);
    if (bits.length) lines.push({ text: `↩ ${bits.join(' · ')}`, cls: 'text-teal-800' });
  }
  if (o.replaces_display_id && o.old_goods) lines.push({ text: OLD_GOODS[o.old_goods], cls: 'text-sky-800' });
  if (o.customer_note) lines.push({ text: `“${o.customer_note}”`, cls: 'italic text-amber-800' });
  if (!b.length && !lines.length) return empty ? <span className="text-xs text-ink-faint">—</span> : null; // (flagged orders always have a badge)
  return (
    <span className="block min-w-0 space-y-1">
      {b.length > 0 && <span className="flex flex-wrap gap-1">{b.map((x, k) => (
        <span key={k} title={x.title ?? x.text} className={clsx('max-w-full truncate rounded-md px-1.5 py-0.5 text-[11px] font-semibold leading-4', x.cls)}>{x.text}</span>
      ))}</span>}
      {lines.map((l, k) => <span key={k} title={l.text} className={clsx('block text-xs leading-snug [overflow-wrap:anywhere] line-clamp-2', l.cls)}>{l.text}</span>)}
      {buttons && <IssueButtons o={o} />}
    </span>
  );
}

// ---- copy and call ----

const CopyIcon = () => <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden><rect x="7" y="7" width="10" height="10" rx="2" /><path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2" /></svg>;
const CheckIcon = () => <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m4.5 10.5 3.5 3.5 7.5-8" /></svg>;
const PhoneIcon = () => <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" fill="currentColor" aria-hidden><path d="M6.6 2.8c.4-.4 1-.4 1.4 0l1.8 1.9c.4.4.4 1 0 1.4L8.6 7.3a.9.9 0 0 0-.1 1.1 11 11 0 0 0 3.1 3.1c.4.2.8.2 1.1-.1l1.2-1.2c.4-.4 1-.4 1.4 0l1.9 1.8c.4.4.4 1 0 1.4l-1.3 1.3c-.9.9-2.3 1.2-3.5.6A18 18 0 0 1 4.7 7.6c-.6-1.2-.3-2.6.6-3.5l1.3-1.3Z" /></svg>;

// A copy button that appears when the row is hovered (always shown on touch screens); ✓ for a moment once copied.
function CopyButton({ text, what }: { text: string; what: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" title={`Copy ${what}`} aria-label={`Copy ${what}`}
      onClick={(e) => { stop(e); void navigator.clipboard?.writeText(text); setDone(true); setTimeout(() => setDone(false), 1200); }}
      className={clsx('inline-flex h-5 w-5 shrink-0 items-center justify-center rounded transition',
        done ? 'text-[#3F7A0A] opacity-100' : 'text-ink-faint opacity-0 hover:bg-slate-100 hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100')}>
      {done ? <CheckIcon /> : <CopyIcon />}
    </button>
  );
}
function CallButton({ phone }: { phone: string }) {
  return (
    <a href={`tel:${phone}`} onClick={stop} title={`Call ${phone}`} aria-label={`Call ${phone}`}
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#EAF9D6] text-[#3F7A0A] transition hover:bg-brand-lime hover:text-brand-limeFg">
      <PhoneIcon />
    </a>
  );
}

// Name, phone and place, each copyable; a call button beside the phone.
function Customer({ o, large }: { o: OrderCard; large?: boolean }) {
  return (
    <span className="block min-w-0 space-y-0.5">
      <span className="flex min-w-0 items-center gap-1">
        <span className={clsx('truncate font-medium text-ink', large && 'font-semibold')}>{o.customer_name}</span>
        <CopyButton text={o.customer_name} what="name" />
      </span>
      <span className="flex min-w-0 items-center gap-1">
        <span className={clsx('truncate tabular-nums text-ink-mute', large ? 'text-sm' : 'text-xs')}>{o.customer_phone}</span>
        <CallButton phone={o.customer_phone} />
        <CopyButton text={o.customer_phone} what="phone" />
      </span>
      {o.customer_alt_phone && (
        <span className="flex min-w-0 items-center gap-1" title="Alternative number">
          <span className={clsx('truncate tabular-nums text-ink-mute', large ? 'text-sm' : 'text-xs')}><span className="text-ink-faint">alt </span>{o.customer_alt_phone}</span>
          <CallButton phone={o.customer_alt_phone} />
          <CopyButton text={o.customer_alt_phone} what="alternative number" />
        </span>
      )}
      <span className="flex min-w-0 items-center gap-1" title={fullAddress(o)}>
        <span className={clsx('truncate text-ink-soft', large ? 'text-sm' : 'text-xs')}>{place(o)}</span>
        <CopyButton text={fullAddress(o)} what="full address" />
      </span>
    </span>
  );
}

// ---- items, one per line ----

const SHOWN = 5;
function ItemPhoto({ i, size = 'md' }: { i: OrderCard['items'][number]; size?: 'sm' | 'md' }) {
  const box = size === 'sm' ? 'h-7 w-7' : 'h-8 w-8';
  return i.thumbnail
    ? <img src={i.thumbnail} alt="" className={clsx(box, 'shrink-0 rounded-lg object-cover', i.allocated === false && 'ring-2 ring-amber-300')} />
    : <span title={i.title} aria-hidden className={clsx(box, 'flex shrink-0 items-center justify-center rounded-lg bg-purple-50 text-sm text-purple-500')}>✂</span>;
}
function Items({ o, compact, noNote }: { o: OrderCard; compact?: boolean; noNote?: boolean }) {
  const units = o.items.reduce((n, i) => n + i.quantity, 0);
  const shown = compact ? 3 : SHOWN;
  return (
    <span className="block min-w-0 space-y-1">
      {o.items.slice(0, shown).map((i) => (
        <span key={i.id} className={clsx('flex min-w-0 items-center', compact ? 'gap-2' : 'gap-2.5')} title={i.allocated === false ? 'Not in stock yet (unallocated)' : undefined}>
          <ItemPhoto i={i} size={compact ? 'sm' : 'md'} />
          <span className={clsx('min-w-0 truncate text-ink', compact ? 'text-[13px]' : 'text-sm')}>
            <span className="font-semibold tabular-nums">{i.quantity} ×</span> {i.title}{i.variant_title && <span className="text-ink-mute"> · {i.variant_title}</span>}
          </span>
        </span>
      ))}
      {(o.items.length > shown || o.items.length > 1) && (
        <span className={clsx('block text-xs text-ink-mute', compact ? 'pl-9' : 'pl-[2.625rem]')}>
          {o.items.length > shown && <>+{o.items.length - shown} more · </>}{o.items.length} items · {units} units
        </span>
      )}
      {o.customer_note && !noNote && <span className={clsx('block truncate text-xs italic text-amber-800', compact ? 'pl-9' : 'pl-[2.625rem]')} title={o.customer_note}>“{o.customer_note}”</span>}
    </span>
  );
}

// The parcel's courier, consignment ID (click to copy), tracking and, where it matters, the courier's charge.
function Consignment({ o, charges }: { o: OrderCard; charges?: boolean }) {
  const parcels = o.parcels.filter((p) => (charges ? ['delivered', 'returning', 'returned'] : ['packed', 'shipped']).includes(p.status));
  if (!parcels.length) return <span className="text-xs text-ink-faint">—</span>;
  return (
    <span className="block min-w-0 space-y-1.5">
      {parcels.map((p) => (
        <span key={p.id} className="block min-w-0">
          <span className="block text-xs text-ink-mute">{p.courier === 'manual' ? 'Own delivery' : label(p.courier)}</span>
          {p.consignment_id ? (
            <span className="flex min-w-0 items-center gap-1">
              <span className="truncate font-mono text-sm font-semibold text-ink">{p.consignment_id}</span>
              <CopyButton text={p.consignment_id} what="consignment ID" />
            </span>
          ) : <span className="block text-xs text-ink-faint">Not booked</span>}
          {charges && <span className={clsx('block text-xs tabular-nums', p.fee_confirmed ? 'text-ink-soft' : 'text-amber-700')}>Charge {taka(p.courier_fee)}{p.fee_confirmed ? ' ✓' : ' · booked rate'}</span>}
          {p.issue && <span className="block truncate text-xs text-red-600" title={p.issue}>⚠ {p.issue}</span>}
        </span>
      ))}
      {!charges && o.tracking_sent_at && <span className="block text-xs text-[#3F7A0A]" title={new Date(o.tracking_sent_at).toLocaleString('en-GB')}>✓ Tracking link sent {ago(o.tracking_sent_at)}</span>}
    </span>
  );
}

function Check({ checked, onChange, label: l }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return <input type="checkbox" aria-label={l} className="h-4 w-4 cursor-pointer accent-brand" checked={checked} onClick={(e) => e.stopPropagation()} onChange={(e) => onChange(e.target.checked)} />;
}

// ---------------------------------------------------------------- the views

export type ViewProps = {
  orders: OrderCard[];
  selected: Set<string>;
  onSelect?: (id: string, v: boolean) => void; // absent: can't act on orders, no checkboxes
  onSelectAll?: (v: boolean) => void;
  showStage: boolean; // the All tab: each order says its stage (a stage tab would only repeat its own name)
  consignment?: boolean;
  charges?: boolean;
  action?: (o: OrderCard) => ReactNode; // a button per order, e.g. Settle
  hidden?: Set<string>; // optional list columns switched off
  issue?: boolean; // the Issues view: a "What happened" column
};

// The Issues view's line: what's wrong or how it ended (its latest event), who and when, and what's left to do.
function IssueLine({ o }: { o: OrderCard }) {
  const e = o.issue_event;
  const flagged = o.open_flags.length > 0;
  const comingBack = o.parcels.some((p) => p.status === 'returning') || (o.open_returns ?? []).length > 0;
  const next = flagged ? null : o.stage === 'returning' ? (comingBack ? null : 'Settle the return charge')
    : o.replaces_display_id && !['delivered', 'settled', 'closed'].includes(o.stage) ? `Replacement: ${STAGE_NAME[o.stage] ?? label(o.stage)}` : null;
  return (
    <span className="block min-w-0 space-y-0.5 text-sm">
      {flagged ? o.open_flags.map((f) => <span key={f.id} className="block text-red-700">⚑ <b className="font-semibold">{label(f.type)}</b>{f.note ? `: ${f.note}` : ''}</span>)
        : e ? <span className="block text-ink">{describeEvent(e.kind, e.data)}</span> : null}
      {o.replaces_display_id && <span className="block text-sky-700">⇄ Exchange for #{o.replaces_display_id}{o.old_goods === 'coming' ? ' · the old one isn\'t back yet' : ''}</span>}
      {e && !flagged && <span className="block text-xs text-ink-mute">{e.actor_name ?? 'system'} · {dateTime(e.at)}</span>}
      {next && <span className="block text-xs font-medium text-amber-700">→ {next}</span>}
      <IssueButtons o={o} />
    </span>
  );
}

// Columns: [✓] Order · [Channel] · Customer · Items · [Consignment] · [Status: All tab] · Amount · Action. Every row is
// its own grid, so every column has a set width (or share): the headings and the rows line up whatever is in them.
function columns(p: Pick<ViewProps, 'onSelect' | 'hidden' | 'consignment' | 'showStage' | 'action' | 'issue'>) {
  const on = (key: string) => !p.hidden?.has(key);
  const show = { channel: on('channel'), customer: on('customer'), items: on('items'), consignment: !!p.consignment && on('consignment'), status: p.showStage && on('status'), amount: on('amount'), issue: !!p.issue, notes: on('notes') };
  const hasAction = !!p.action;
  const cols = [p.onSelect && '1.25rem', '7.5rem', show.channel && '6.5rem', show.customer && 'minmax(0,1fr)', show.issue && 'minmax(0,1.5fr)', show.items && 'minmax(0,1.3fr)', show.notes && 'minmax(0,1fr)', show.consignment && '10rem',
    show.status && '8.5rem', show.amount && '6.5rem', hasAction && '9.75rem', !show.customer && !show.items && 'minmax(0,1fr)'].filter(Boolean).join(' ');
  return { show, cols, hasAction };
}
const EDGE = 'px-4 md:px-8';

// The column headings: a row of their own above the scrolling list (so rows never pass over them).
export function OrderListHeader(p: ViewProps) {
  const { show, cols, hasAction } = columns(p);
  return (
    <div className={clsx('hidden shrink-0 border-y border-line bg-[#F3F2ED] [scrollbar-gutter:stable] xl:block', 'overflow-hidden')}>
      <div className={clsx('grid items-center gap-x-4 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-ink-mute', EDGE)} style={{ gridTemplateColumns: cols }}>
        {p.onSelect && <span />}
        <span>Order</span>{show.channel && <span>Channel</span>}{show.customer && <span>Customer</span>}{show.issue && <span>What happened</span>}{show.items && <span>Items</span>}{show.notes && <span>Notes</span>}{show.consignment && <span>{p.charges ? 'Consignment · charge' : 'Consignment'}</span>}
        {show.status && <span>Status</span>}{show.amount && <span>Amount</span>}{hasAction && <span className="text-right">Action</span>}{!show.customer && !show.items && <span />}
      </div>
    </div>
  );
}

export function OrderList(p: ViewProps) {
  const nav = useNavigate();
  const { show, cols, hasAction } = columns(p);
  return (
    <div>
      {/* Wide screens: aligned columns, edge to edge (the headings are OrderListHeader) */}
      <div className="hidden xl:block">
        {p.orders.map((o) => {
          const sel = p.selected.has(o.id);
          return (
            <div key={o.id} onClick={() => nav(`/orders/${o.id}`)} style={{ gridTemplateColumns: cols }}
              className={clsx('group relative grid cursor-pointer items-start gap-x-4 border-b border-line py-3 transition', EDGE,
                sel ? 'bg-brand-soft/60' : alarm(o) ? 'bg-red-50 shadow-[inset_3px_0_0_#dc2626] hover:bg-red-100/70' : 'hover:bg-slate-50')}>
              {p.onSelect && <span className="pt-1"><Check checked={sel} onChange={(v) => p.onSelect!(o.id, v)} label={`Select order ${o.display_id}`} /></span>}
              <span className="block min-w-0 space-y-1">
                <Link to={`/orders/${o.id}`} onClick={stop} className="block text-[15px] font-semibold leading-tight text-ink hover:text-brand">#{o.display_id}</Link>
                <When o={o} />
                <span className="block pt-0.5"><Waiting o={o} /></span>
                {!show.notes && o.on_hold && <span className="block text-xs font-medium text-red-700">⏸ On hold{o.hold_reason ? `: ${o.hold_reason}` : ''}</span>}
              </span>
              {show.channel && <Source o={o} />}
              {show.customer && <Customer o={o} />}
              {show.issue && <IssueLine o={o} />}
              {show.items && <Items o={o} noNote={show.notes} />}
              {show.notes && <Notes o={o} buttons={!show.issue} />}
              {show.consignment && <Consignment o={o} charges={p.charges} />}
              {show.status && <span className="pt-0.5"><StagePill o={o} /></span>}
              {show.amount && <span className="block">
                <span className="block font-semibold tabular-nums text-ink">{taka(o.total)}</span>
                <PayLine o={o} />
              </span>}
              {hasAction && <span className="flex justify-end" onClick={stop}>{p.action!(o)}</span>}
              {!show.customer && !show.items && <span />}
            </div>
          );
        })}
      </div>

      {/* Narrower screens: a stacked row */}
      <div className="divide-y divide-line xl:hidden">
        {p.orders.map((o) => {
          const sel = p.selected.has(o.id);
          const action = p.action?.(o);
          return (
            <div key={o.id} onClick={() => nav(`/orders/${o.id}`)} className={clsx('group flex cursor-pointer gap-3 px-4 py-3.5 transition',
              sel ? 'bg-brand-soft/60' : alarm(o) ? 'bg-red-50 shadow-[inset_3px_0_0_#dc2626]' : 'hover:bg-slate-50')}>
              {p.onSelect && <span className="pt-0.5"><Check checked={sel} onChange={(v) => p.onSelect!(o.id, v)} label={`Select order ${o.display_id}`} /></span>}
              <span className="block min-w-0 flex-1 space-y-2">
                <span className="flex items-start justify-between gap-3">
                  <span className="block min-w-0">
                    <Link to={`/orders/${o.id}`} onClick={stop} className="font-semibold text-ink">#{o.display_id}</Link>
                    <When o={o} />
                    <Source o={o} inline />
                  </span>
                  <span className="block shrink-0 text-right"><span className="block font-semibold tabular-nums">{taka(o.total)}</span><PayLine o={o} /></span>
                </span>
                <span className="flex flex-wrap items-center gap-1.5">{p.showStage && <StagePill o={o} />}<Waiting o={o} /></span>
                <Notes o={o} empty={false} buttons={!p.issue} />
                {p.issue && <IssueLine o={o} />}
                <span className="grid gap-3 sm:grid-cols-2"><Customer o={o} /><Items o={o} noNote /></span>
                {p.consignment && <span className="block"><Consignment o={o} charges={p.charges} /></span>}
                {action && <span className="flex justify-end" onClick={stop}>{action}</span>}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// Cards: compact enough for five across on a big screen. Columns: the chosen count on wide screens, fewer below.
const COLS: Record<CardCols, string> = { 3: 'lg:grid-cols-3', 4: 'lg:grid-cols-3 xl:grid-cols-4', 5: 'lg:grid-cols-3 xl:grid-cols-5' };
export function OrderCards(p: ViewProps & { cols?: CardCols }) {
  const nav = useNavigate();
  return (
    // Narrower cards (more columns): their contents drawn a little smaller, so they stay short.
    <FitGrid className={clsx('grid grid-cols-1 gap-3 sm:grid-cols-2', COLS[p.cols ?? 4])}>
      {p.orders.map((o) => {
        const sel = p.selected.has(o.id);
        const action = p.action?.(o);
        return (
          <div key={o.id} onClick={() => nav(`/orders/${o.id}`)}
            className={clsx('group relative flex min-w-0 cursor-pointer flex-col overflow-hidden rounded-xl border p-3 shadow-sm transition hover:-translate-y-px hover:shadow-md',
              sel ? 'border-brand bg-white ring-2 ring-brand-lime/30' : alarm(o) ? 'border-red-200 bg-red-50 shadow-[inset_3px_0_0_#dc2626]' : 'border-line bg-white hover:border-slate-300')}>
            {/* #number, marks, the amount */}
            <div className="flex items-start gap-2">
              {p.onSelect && <span className="pt-px"><Check checked={sel} onChange={(v) => p.onSelect!(o.id, v)} label={`Select order ${o.display_id}`} /></span>}
              <span className="min-w-0 flex-1">
                <Link to={`/orders/${o.id}`} onClick={stop} className="block text-[15px] font-semibold leading-tight text-ink hover:text-brand">#{o.display_id}</Link>
                <When o={o} />
              </span>
              <span className="shrink-0 text-right">
                <span className="block font-semibold leading-tight tabular-nums text-ink">{taka(o.total)}</span>
                <PayLine o={o} />
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1">{p.showStage && <StagePill o={o} />}<Waiting o={o} /></div>
            {p.issue && <div className="mt-2 rounded-lg bg-slate-50 px-2.5 py-2"><IssueLine o={o} /></div>}
            {(badgesOf(o).length > 0 || o.customer_note) && <div className="mt-2"><Notes o={o} empty={false} buttons={!p.issue} /></div>}

            <div className="mt-2.5 border-t border-line pt-2.5"><Customer o={o} /></div>
            <div className="mt-2.5"><Items o={o} compact noNote /></div>
            {p.consignment && <div className="mt-2.5 rounded-lg bg-slate-50 px-2.5 py-2"><Consignment o={o} charges={p.charges} /></div>}

            {action && <div className="mt-auto flex justify-end pt-3" onClick={stop}>{action}</div>}
          </div>
        );
      })}
    </FitGrid>
  );
}
