// The two ways to look at a list of orders: a list with aligned columns (a two-line row on narrower screens), or a
// grid of cards. Both show the same things in the same order: who, what, where it stands, how much.
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { channelOf } from '../../components/status.tsx';
import { clsx } from '../../components/ui.tsx';
import { ago, label, taka, waited } from '../../lib/format.ts';
import type { OrderCard } from './shared.tsx';

// ---------------------------------------------------------------- the view switch (remembered on this computer)

export type View = 'list' | 'cards';
export function useOrderView(): [View, (v: View) => void] {
  const [view, setView] = useState<View>(() => (localStorage.getItem('orders.view') === 'cards' ? 'cards' : 'list'));
  useEffect(() => { localStorage.setItem('orders.view', view); }, [view]);
  return [view, setView];
}

export function ViewSwitch({ value, onChange }: { value: View; onChange: (v: View) => void }) {
  const btn = (v: View, title: string, icon: ReactNode) => (
    <button type="button" title={title} aria-label={title} aria-pressed={value === v} onClick={() => onChange(v)}
      className={clsx('flex w-6 items-center justify-center rounded-md transition', value === v ? 'bg-white text-ink shadow-sm' : 'text-ink-mute hover:text-ink')}>
      {icon}
    </button>
  );
  return (
    <div role="group" aria-label="View" className="flex h-7 items-stretch gap-0.5 rounded-lg bg-slate-100 p-0.5">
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

// The few things worth flagging on an order: its kind, who took it, holds, flags, missing stock.
function Tags({ o }: { o: OrderCard }) {
  const tags: [string, string][] = [];
  if (o.order_type !== 'ready_stock') tags.push([label(o.order_type), 'bg-purple-50 text-purple-700']);
  if (o.created_via === 'ai') tags.push(['✦ AI', 'bg-brand-soft text-brand-dark']);
  if (o.on_hold) tags.push([`On hold${o.hold_reason ? `: ${o.hold_reason}` : ''}`, 'bg-orange-50 text-orange-700']);
  if (o.unallocated > 0) tags.push([o.stock_in ? '◆ Stock in, allocate' : '◇ Waiting for stock', o.stock_in ? 'bg-[#EAF9D6] text-[#2F5B06]' : 'bg-amber-50 text-amber-800']);
  for (const f of o.open_flags) tags.push([`⚑ ${label(f.type)}`, 'bg-red-50 text-red-700']);
  if (!tags.length) return null;
  return <span className="flex flex-wrap gap-1">{tags.map(([t, c], k) => <span key={k} title={t} className={clsx('max-w-[11rem] truncate rounded-md px-1.5 py-0.5 text-[11px] font-medium', c)}>{t}</span>)}</span>;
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
  const box = size === 'sm' ? 'h-9 w-9' : 'h-10 w-10';
  return i.thumbnail
    ? <img src={i.thumbnail} alt="" className={clsx(box, 'shrink-0 rounded-lg object-cover', i.allocated === false && 'ring-2 ring-amber-300')} />
    : <span title={i.title} aria-hidden className={clsx(box, 'flex shrink-0 items-center justify-center rounded-lg bg-purple-50 text-sm text-purple-500')}>✂</span>;
}
function Items({ o }: { o: OrderCard }) {
  const units = o.items.reduce((n, i) => n + i.quantity, 0);
  return (
    <span className="block min-w-0 space-y-1.5">
      {o.items.slice(0, SHOWN).map((i) => (
        <span key={i.id} className="flex min-w-0 items-center gap-2.5" title={i.allocated === false ? 'Not in stock yet (unallocated)' : undefined}>
          <ItemPhoto i={i} />
          <span className="min-w-0 truncate text-sm text-ink">
            <span className="font-semibold tabular-nums">{i.quantity} ×</span> {i.title}{i.variant_title && <span className="text-ink-mute"> · {i.variant_title}</span>}
          </span>
        </span>
      ))}
      {(o.items.length > SHOWN || o.items.length > 1) && (
        <span className="block pl-[3.125rem] text-xs text-ink-mute">
          {o.items.length > SHOWN && <>+{o.items.length - SHOWN} more · </>}{o.items.length} items · {units} units
        </span>
      )}
      {o.customer_note && <span className="block truncate pl-[3.125rem] text-xs italic text-amber-800" title={o.customer_note}>“{o.customer_note}”</span>}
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
};

export function OrderList(p: ViewProps) {
  const nav = useNavigate();
  const hasAction = !!p.action && p.orders.some((o) => p.action!(o));
  // Columns: [✓] Order · Customer · Items · [Consignment] · [Status: All tab] · Amount · [action]
  // Every row is its own grid, so every column has a set width (or share): rows then line up whatever is in them.
  const cols = [p.onSelect && '1.25rem', '7.5rem', '6.5rem', 'minmax(0,1fr)', 'minmax(0,1.6fr)', p.consignment && '10rem', p.showStage && '8.5rem', '6.5rem', hasAction && '8.5rem'].filter(Boolean).join(' ');
  return (
    <div>
      {/* Wide screens: aligned columns */}
      <div className="hidden xl:block">
        <div className="grid items-center gap-x-4 rounded-t-xl border-b border-line bg-slate-50/70 px-5 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-ink-mute" style={{ gridTemplateColumns: cols }}>
          {p.onSelect && <Check checked={p.orders.length > 0 && p.orders.every((o) => p.selected.has(o.id))} onChange={(v) => p.onSelectAll?.(v)} label="Select all on this page" />}
          <span>Order</span><span>Channel</span><span>Customer</span><span>Items</span>{p.consignment && <span>{p.charges ? 'Consignment · charge' : 'Consignment'}</span>}
          {p.showStage && <span>Status</span>}<span>Amount</span>{hasAction && <span>Action</span>}
        </div>
        {p.orders.map((o) => {
          const sel = p.selected.has(o.id);
          return (
            <div key={o.id} onClick={() => nav(`/orders/${o.id}`)} style={{ gridTemplateColumns: cols }}
              className={clsx('group grid cursor-pointer items-start gap-x-4 border-b border-line px-5 py-4 transition last:border-b-0', sel ? 'bg-brand-soft/60' : 'hover:bg-slate-50')}>
              {p.onSelect && <span className="pt-1"><Check checked={sel} onChange={(v) => p.onSelect!(o.id, v)} label={`Select order ${o.display_id}`} /></span>}
              <span className="block min-w-0 space-y-1">
                <Link to={`/orders/${o.id}`} onClick={stop} className="block text-[15px] font-semibold leading-tight text-ink hover:text-brand">#{o.display_id}</Link>
                <When o={o} />
                <span className="flex flex-col items-start gap-1 pt-0.5"><Waiting o={o} /><Tags o={o} /></span>
              </span>
              <Source o={o} />
              <Customer o={o} />
              <Items o={o} />
              {p.consignment && <Consignment o={o} charges={p.charges} />}
              {p.showStage && <span className="pt-0.5"><StagePill o={o} /></span>}
              <span className="block">
                <span className="block font-semibold tabular-nums text-ink">{taka(o.total)}</span>
                <PayLine o={o} />
              </span>
              {hasAction && <span className="flex" onClick={stop}>{p.action!(o)}</span>}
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
            <div key={o.id} onClick={() => nav(`/orders/${o.id}`)} className={clsx('group flex cursor-pointer gap-3 px-4 py-3.5 transition', sel ? 'bg-brand-soft/60' : 'hover:bg-slate-50')}>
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
                <span className="flex flex-wrap items-center gap-1.5">{p.showStage && <StagePill o={o} />}<Waiting o={o} /><Tags o={o} /></span>
                <span className="grid gap-3 sm:grid-cols-2"><Customer o={o} /><Items o={o} /></span>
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

export function OrderCards(p: ViewProps & { narrow?: boolean }) {
  const nav = useNavigate();
  return (
    <div className={clsx('grid gap-4 sm:grid-cols-2', p.narrow ? '2xl:grid-cols-3' : 'xl:grid-cols-3 2xl:grid-cols-4')}>
      {p.orders.map((o) => {
        const sel = p.selected.has(o.id);
        const action = p.action?.(o);
        return (
          <div key={o.id} onClick={() => nav(`/orders/${o.id}`)}
            className={clsx('group flex cursor-pointer flex-col rounded-xl border bg-white p-4 shadow-sm transition hover:-translate-y-px hover:shadow-md',
              sel ? 'border-brand ring-2 ring-brand-lime/30' : 'border-line hover:border-slate-300')}>
            <div className="flex items-start justify-between gap-2">
              <span className="flex min-w-0 items-start gap-2.5">
                {p.onSelect && <span className="pt-0.5"><Check checked={sel} onChange={(v) => p.onSelect!(o.id, v)} label={`Select order ${o.display_id}`} /></span>}
                <span className="block min-w-0">
                  <Link to={`/orders/${o.id}`} onClick={stop} className="text-[15px] font-semibold text-ink hover:text-brand">#{o.display_id}</Link>
                  <When o={o} />
                  <Source o={o} inline />
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1">{p.showStage && <StagePill o={o} />}<Waiting o={o} /></span>
            </div>
            <div className="mt-2"><Tags o={o} /></div>

            <div className="mt-3"><Customer o={o} large /></div>
            <div className="mt-4"><Items o={o} /></div>
            {p.consignment && <div className="mt-3 rounded-lg bg-slate-50 px-3 py-2.5"><Consignment o={o} charges={p.charges} /></div>}

            <div className="mt-auto pt-4">
              <div className="flex items-end justify-between gap-2 border-t border-line pt-3">
                <span>
                  <span className="block text-lg font-semibold leading-tight tabular-nums text-ink">{taka(o.total)}</span>
                  <PayLine o={o} />
                </span>
                {action && <span onClick={stop}>{action}</span>}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
