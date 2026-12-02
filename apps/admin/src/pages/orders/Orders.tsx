// The orders page: one period (this month by default), one search and one set of filters on top, and the stage
// tabs under them, counted for that same period. "All" lists every order of the period; each stage tab is a work
// queue (oldest waiting first) where many orders can be selected and moved on at once.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { DateRangeNav, UnitSwitch } from '../../components/DateRange.tsx';
import { Button, Card, Empty, ErrorNote, Field, Input, Modal, Select, Spinner, Stat, Textarea, clsx } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { isDate, periodLabel, thisMonth, type Range } from '../../lib/dates.ts';
import { taka, waited } from '../../lib/format.ts';
import { EMPTY, FILTER_KEYS, FilterDialog, FilterIcon, countFilters, filterChips, filterQuery, readFilters, type Filters } from './OrderFilters.tsx';
import { DeliveryTimingModal, HoldModal, PackingListModal, PackingListPrint, RowAction, packOrdersOf, type PackOrder, type Step } from './OrderModals.tsx';
import { ResolveModal } from './ResolveModal.tsx';
import { useNewOrder } from './NewOrderDialog.tsx';
import { useEditOrder } from './EditOrderDialog.tsx';
import { ColumnsMenu, OrderCards, OrderList, OrderListHeader, STAGE_STYLE, ViewSwitch, useCardCols, useColumns, useOrderView } from './OrderViews.tsx';
import { CHARGE_TABS, CONSIGNMENT_TABS, PackingSlips, STAGES, SettleModal, WHEN_USED, type OrderCard } from './shared.tsx';
import { TopBarSlot } from '../../components/TopBar.tsx';
import { TabStrip } from '../../components/TabStrip.tsx';

type Counts = {
  stages: Record<string, { count: number; on_hold: number; oldest_waiting_minutes: number | null }>; total: number; earlier_open: number;
  settled: { orders: number; revenue: number; courier_charges: number };
  flags_open: number; follow_ups_due: number; ai_drafts: number; unallocated: number; unallocated_stock_in: number;
  issues?: Record<string, number>;
};
// The Issues view: what needs action, and the log of how problems ended (dated by when they happened).
const ISSUE_VIEWS = [
  { value: 'open', label: 'Needs action', dot: 'bg-red-500', help: 'Open flags, goods coming back, and exchanges still on their way, whatever their date' },
  { value: 'resolved', label: 'Resolved', dot: null, help: 'Flags resolved in the period, and how each ended' },
  { value: 'cancelled', label: 'Cancelled', dot: null, help: 'Orders cancelled in the period' },
  { value: 'returns', label: 'Returns', dot: null, help: 'Sent back (refused, denied) or returned after delivery, in the period' },
  { value: 'exchanges', label: 'Exchanges', dot: null, help: 'Orders exchanged in the period, with their replacement' },
];
// Stages that live in Issues rather than the stage row.
const ISSUE_STAGES = ['flagged', 'returning'];
type BulkResult = { ok: number; failed: number; results: { id: string; ok: boolean; message?: string }[] };

const PAGE = 50;

// Bulk actions per tab. courier: uses the courier picked beside the buttons. noCourier: packs without one.
const ACTIONS: Record<string, { action: string; label: string; primary?: boolean; courier?: boolean; noCourier?: boolean }[]> = {
  flagged: [{ action: 'resolve_flags', label: 'Back to work', primary: true }, { action: 'cancel', label: 'Cancel' }],
  to_confirm: [{ action: 'confirm', label: 'Confirm', primary: true }, { action: 'allocate', label: 'Allocate stock' }, { action: 'hold', label: 'Hold' }, { action: 'cancel', label: 'Cancel' }],
  in_production: [{ action: 'hold', label: 'Hold' }],
  to_pack: [{ action: 'pack', label: 'Book courier', primary: true, courier: true }, { action: 'pack', label: 'Mark as packed', noCourier: true }, { action: 'ship', label: 'Dispatched' }, { action: 'hold', label: 'Hold' }],
  to_ship: [{ action: 'book', label: 'Book courier', primary: true, courier: true }, { action: 'ship', label: 'Dispatched' }],
  courier_booked: [{ action: 'ship', label: 'Dispatched', primary: true }, { action: 'send_tracking', label: 'Send tracking link' }],
  in_transit: [{ action: 'deliver', label: 'Mark delivered', primary: true }, { action: 'send_tracking', label: 'Send tracking link' }],
  delivered: [{ action: 'settle', label: 'Settle at shown charges', primary: true }],
  returning: [{ action: 'settle', label: 'Settle at shown charges' }],
  settled: [], all: [],
  issues: [{ action: 'resolve_flags', label: 'Back to work' }],
};

// The period in the URL: none means this month, range=all means every order ever.
function readRange(p: URLSearchParams): Range {
  if (p.get('range') === 'all') return null;
  const from = p.get('from'), to = p.get('to');
  if (isDate(from) && isDate(to)) return from <= to ? { from, to } : { from: to, to: from };
  return thisMonth();
}

export function Orders() {
  const [params, setParams] = useSearchParams();
  // To confirm is where the day starts: it's the tab the page opens on. Issues (?issue=…) replace the stage row;
  // the old Flagged and Coming back stages open Issues' "Needs action".
  const rawStage = params.get('stage') ?? 'to_confirm';
  const issue = ISSUE_VIEWS.some((v) => v.value === params.get('issue')) ? params.get('issue')! : ISSUE_STAGES.includes(rawStage) ? 'open' : null;
  const stage = issue ? 'issues' : rawStage;
  const qc = useQueryClient();
  const can = useCan();

  // ---- the period, search and filters, all in the URL ----
  const range = readRange(params);
  const filters = readFilters(params);
  const carry = params.get('carry') === 'true';
  const offset = Number(params.get('offset') ?? 0);
  const [q, setQ] = useState(params.get('q') ?? '');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const update = (fn: (n: URLSearchParams) => void) => { const n = new URLSearchParams(params); fn(n); n.delete('offset'); setParams(n); };
  const setRange = (r: Range) => update((n) => {
    n.delete('from'); n.delete('to'); n.delete('range');
    const m = thisMonth();
    if (!r) n.set('range', 'all');
    else if (r.from !== m.from || r.to !== m.to) { n.set('from', r.from); n.set('to', r.to); }
  });
  const setFilters = (f: Filters) => update((n) => { for (const k of FILTER_KEYS) n.delete(k); for (const [k, v] of Object.entries(filterQuery(f))) n.set(k, v); });
  const setStage = (s: string) => update((n) => { n.delete('issue'); if (s === 'to_confirm') n.delete('stage'); else n.set('stage', s); });
  const setIssue = (i: string) => update((n) => { n.delete('stage'); n.set('issue', i); });
  const active = countFilters(filters);
  const chips = filterChips(filters);

  // What the list and the tab counts share; the filter dialog's live count uses the same base.
  const base: Record<string, string> = { ...(params.get('q') ? { q: params.get('q')! } : {}), ...(range ?? {}), ...(carry ? { carry: 'true' } : {}) };
  const shared = { ...base, ...filterQuery(filters) };
  const counts = useQuery({ queryKey: ['processing', shared], queryFn: () => api<Counts>('/admin/orders/processing', { query: shared }), placeholderData: (prev) => prev });
  const query = issue ? { ...shared, issue } : { ...shared, ...(stage !== 'all' ? { stage, sort: stage === 'settled' ? 'newest' : 'waiting' } : {}) };
  const list = useQuery({ queryKey: ['orders', 'list', query, offset], queryFn: () => api<{ orders: OrderCard[]; count: number }>('/admin/orders', { query: { ...query, limit: PAGE, offset } }) });

  // ---- selection and bulk actions ----
  const store = useQuery({ queryKey: ['settings'], queryFn: () => api<{ settings: { store: { name: string } & Record<string, string>; couriers: { default: string } } }>('/admin/settings'), enabled: can('settings:read') });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [courier, setCourier] = useState('');
  const [result, setResult] = useState<BulkResult | null>(null);
  const [flagOpen, setFlagOpen] = useState(false);
  const [printing, setPrinting] = useState<OrderCard[] | null>(null);
  const [settling, setSettling] = useState<OrderCard | null>(null);
  const [view, setView] = useOrderView();
  const [cardCols, cycleCols] = useCardCols();
  const newOrder = useNewOrder();
  const editOrder = useEditOrder();
  const [hiddenCols, toggleCol] = useColumns();
  useEffect(() => setSel(new Set()), [stage, params.toString()]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (store.data && !courier) { const d = store.data.settings.couriers.default; setCourier(d && d !== 'manual' ? d : 'steadfast'); } }, [store.data, courier]);
  useEffect(() => { if (printing) { const t = setTimeout(() => { window.print(); setPrinting(null); }, 50); return () => clearTimeout(t); } }, [printing]);

  const orders = list.data?.orders ?? [];
  const chosen = useMemo(() => orders.filter((o) => sel.has(o.id)), [orders, sel]);
  const refreshAll = () => { qc.invalidateQueries({ queryKey: ['orders'] }); qc.invalidateQueries({ queryKey: ['processing'] }); };
  // The bulk endpoint, for the ticked orders or, from a row's button, just that one (same rules either way).
  const bulk = useMutation({
    mutationFn: ({ ids, ...b }: Record<string, unknown> & { ids?: string[] }) => post<BulkResult>('/admin/orders/bulk', { ids: ids ?? [...sel], ...b }),
    onSuccess: (r, vars) => { setResult(r); if (!vars.ids) setSel(new Set()); refreshAll(); },
  });
  // Send one order's tracking link (SMS, and its chat when it has one); what happened shows where the selection bar goes.
  const [note, setNote] = useState<{ text: string; ok: boolean } | null>(null);
  const sendTracking = useMutation({
    mutationFn: (id: string) => post<{ tracking: { message: string; sent: boolean } }>(`/admin/orders/${id}/send-tracking`),
    onSuccess: (r) => { setNote({ text: r.tracking.message, ok: r.tracking.sent }); refreshAll(); },
    onError: (e) => setNote({ text: (e as Error).message, ok: false }),
  });
  const settle = useMutation({
    mutationFn: ({ id, fees }: { id: string; fees: { parcel_id: string; courier_fee: number }[] }) => post(`/admin/orders/${id}/settle`, { fees }),
    onSuccess: () => { setSettling(null); refreshAll(); },
  });
  const [resolving, setResolving] = useState<{ o: OrderCard; mode: 'resolve' | 'returns' } | null>(null);
  // Holding asks why (one order from its row, or the ticked ones); when to deliver, per order.
  const [holding, setHolding] = useState<{ orders: OrderCard[]; ticked: boolean } | null>(null);
  const [timingFor, setTimingFor] = useState<OrderCard | null>(null);
  const timing = useMutation({
    mutationFn: (b: { timing: string | null; date: string | null }) => post(`/admin/orders/${timingFor!.id}/delivery-timing`, b),
    onSuccess: () => { setNote({ text: `#${timingFor!.display_id}: delivery timing saved`, ok: true }); setTimingFor(null); refreshAll(); },
  });
  // Goods a customer sent back have arrived (written off, if it was damaged).
  const receive = useMutation({
    mutationFn: ({ rid, damaged }: { rid: string; o: OrderCard; damaged: boolean }) => post(`/admin/returns/${rid}/receive`, { damaged }),
    onSuccess: (_, v) => { setNote({ text: `#${v.o.display_id}: received back${v.damaged ? ', written off' : ''}`, ok: true }); refreshAll(); },
    onError: (e) => setNote({ text: (e as Error).message, ok: false }),
  });
  const [packing, setPacking] = useState(false);
  const [printList, setPrintList] = useState<PackOrder[] | null>(null);
  const packOrders = useMemo(() => packOrdersOf(chosen), [chosen]);
  useEffect(() => { if (printList) { const t = setTimeout(() => { window.print(); setPrintList(null); }, 50); return () => clearTimeout(t); } }, [printList]);
  const nav = useNavigate();

  const actions = ACTIONS[stage] ?? [];
  const consignment = CONSIGNMENT_TABS.includes(stage);
  const charges = CHARGE_TABS.includes(stage);
  const c = counts.data;
  // Stage pills: All, then each stage (In production, Packed and Coming back only while they hold orders).
  const tabs = [
    { value: 'all', label: 'All', count: c?.total ?? null, dot: null as string | null },
    ...STAGES.filter((s) => !ISSUE_STAGES.includes(s.value) && (!WHEN_USED.includes(s.value) || stage === s.value || (c?.stages[s.value]?.count ?? 0) > 0))
      .map((s) => ({ value: s.value as string, label: s.label as string, count: c?.stages[s.value]?.count ?? null, dot: STAGE_STYLE[s.value]?.dot ?? null })),
  ];
  const toggle = (id: string, v: boolean) => setSel((s) => { const n = new Set(s); if (v) n.add(id); else n.delete(id); return n; });
  // Each order's next step, from its own stage (so the All tab shows the right one on every row); the rest in "⋯".
  const busyId = bulk.isPending ? bulk.variables?.ids?.[0] : sendTracking.isPending ? sendTracking.variables : receive.isPending ? receive.variables?.o.id : null;
  const one = (o: OrderCard, action: string, extra: Record<string, unknown> = {}) => bulk.mutate({ action, ids: [o.id], ...extra });
  const COURIER: Record<string, string> = { steadfast: 'Steadfast', redx: 'RedX', pathao: 'Pathao' };
  const otherCouriers = (o: OrderCard, action: string): Step[] => Object.keys(COURIER).filter((x) => x !== courier)
    .map((x) => ({ label: `Book with ${COURIER[x]}`, run: () => one(o, action, { courier: x }) }));
  const onTheRoad = (o: OrderCard) => o.parcels.some((p) => p.status === 'packed' || p.status === 'shipped');
  const booked = (o: OrderCard) => o.parcels.some((p) => p.consignment_id && (p.status === 'packed' || p.status === 'shipped'));
  const stepsFor = (o: OrderCard): Step[] => {
    const open: Step = { label: 'Open', run: () => nav(`/orders/${o.id}`) };
    if (!can('orders:write')) return [open];
    const hold: Step = o.on_hold ? { label: 'Release hold', run: () => one(o, 'release_hold') } : { label: 'Hold…', run: () => setHolding({ orders: [o], ticked: false }) };
    const when: Step = { label: 'Delivery timing…', run: () => { timing.reset(); setTimingFor(o); } };
    const flag: Step = { label: '⚑ Flag', run: () => { setSel(new Set([o.id])); setFlagOpen(true); } };
    const edit: Step = { label: 'Edit order', run: () => editOrder(o.id) };
    const returns: Step = { label: 'Return or exchange…', run: () => setResolving({ o, mode: 'returns' }) };
    const ret = o.open_returns?.[0];
    const cancel: Step = { label: 'Cancel order', danger: true, run: () => { if (confirm(`Cancel order #${o.display_id}? Its stock is released.`)) one(o, 'cancel'); } };
    const settleIt: Step = { label: 'Settle', disabled: onTheRoad(o), hint: onTheRoad(o) ? 'A parcel is still with the courier' : undefined, run: () => { settle.reset(); setSettling(o); } };
    const track: Step = { label: o.tracking_sent_at ? 'Resend tracking link' : 'Send tracking link', disabled: !booked(o),
      hint: `SMS to ${o.customer_phone}${o.conversation_id ? ' and a message in their chat' : ''}`, run: () => sendTracking.mutate(o.id) };
    // Flagged: it stays in its stage, and the first thing to do is resolve it (the same decision Issues offers).
    const flagged = o.open_flags.length > 0 && o.status !== 'cancelled';
    const resolveIt: Step = { label: 'Resolve', hint: 'Flagged: decide what happens (it\'s in Issues too)', run: () => setResolving({ o, mode: 'resolve' }) };
    const base = ((): Step[] => { switch (o.stage) {
      case 'to_confirm': return o.unallocated > 0 && !o.stock_in
        ? [{ label: 'Needs stock', disabled: true, hint: 'Not in stock yet: confirm it once the stock comes in', run: () => {} }, edit, when, hold, flag, cancel]
        : [{ label: 'Confirm', run: () => one(o, 'confirm') }, edit, when, hold, flag, cancel];
      case 'in_production': return [{ label: 'Mark ready', run: () => one(o, 'ready') }, edit, when, hold, flag, cancel];
      case 'to_pack': return [{ label: `Book ${COURIER[courier] ?? 'courier'}`, run: () => one(o, 'pack', { courier }) }, ...otherCouriers(o, 'pack'),
        { label: 'Mark as packed', run: () => one(o, 'pack', { courier: 'manual' }) },
        { label: 'Dispatched', hint: 'Packed and sent out now (own delivery)', run: () => one(o, 'ship') }, edit, when, hold, flag];
      case 'to_ship': return [{ label: `Book ${COURIER[courier] ?? 'courier'}`, run: () => one(o, 'book', { courier }) }, ...otherCouriers(o, 'book'),
        { label: 'Dispatched', run: () => one(o, 'ship') }, edit, when, flag];
      case 'courier_booked': return [{ label: 'Dispatched', run: () => one(o, 'ship') }, track, edit, when, flag];
      case 'in_transit': return [{ label: 'Delivered', run: () => one(o, 'deliver') }, track, { ...returns, label: 'Refused or denied…' }, edit, flag];
      case 'delivered': return [settleIt, returns, edit, flag, open];
      case 'returning': if (ret && !o.parcels.some((p) => p.status === 'returning')) {
        const what = `${ret.units} unit${ret.units > 1 ? 's' : ''}${ret.replacement_display_id ? `, exchanged for #${ret.replacement_display_id}` : ''}`;
        return [
          { label: ret.write_off ? 'Received · write off' : 'Received back', hint: `${what}${ret.write_off ? ': written off as a loss' : ': back on the shelf'}${Number(ret.refund_amount) > 0 ? `; refunds ${taka(Number(ret.refund_amount))}` : ''}`,
            run: () => receive.mutate({ rid: ret.id, o, damaged: ret.write_off }) },
          ...(ret.write_off ? [] : [{ label: 'Received damaged', hint: 'Written off as a loss', run: () => receive.mutate({ rid: ret.id, o, damaged: true }) }]),
          edit, open];
      }
      return o.parcels.some((p) => p.status === 'returning')
        ? [{ label: 'Received back', hint: 'Back on the shelf; the order is cancelled', run: () => one(o, 'receive_return', { then: 'cancel' }) },
          { label: 'Received, send again', run: () => one(o, 'receive_return', { then: 'resend' }) }, ...(o.settled_at ? [] : [{ ...settleIt, label: 'Settle return charge' }]), edit, open]
        : [settleIt, edit, open];
      default: return o.status === 'cancelled' ? [open] : [open, returns, edit];
    } })();
    // Coming back: receiving it comes first (that also closes the courier's "receive it" flag), resolving after.
    if (flagged && o.stage === 'returning') return [base[0], resolveIt, ...base.slice(1)];
    // Flagged: resolving it comes first. On hold: releasing it (packing and dispatch wait for it). The stage's own steps follow.
    const lead = [...(flagged ? [resolveIt] : []), ...(o.on_hold ? [hold] : [])];
    return lead.length ? [...lead, ...base.filter((s) => s.label !== hold.label && !(flagged && s.label === '⚑ Flag'))] : base;
  };
  const viewProps = {
    orders, selected: sel, showStage: stage === 'all' || !!issue, consignment: consignment && !issue, charges, hidden: hiddenCols, issue: !!issue,
    onSelect: can('orders:write') ? toggle : undefined,
    onSelectAll: (v: boolean) => setSel(v ? new Set(orders.map((o) => o.id)) : new Set()),
    action: (o: OrderCard) => <RowAction steps={stepsFor(o)} busy={busyId === o.id} />,
  };
  const allChosen = orders.length > 0 && orders.every((o) => sel.has(o.id));
  const packable = ['all', 'flagged', 'to_confirm', 'in_production', 'to_pack'].includes(stage);
  const selectAllBox = useRef<HTMLInputElement>(null);
  useEffect(() => { if (selectAllBox.current) selectAllBox.current.indeterminate = sel.size > 0 && !allChosen; });
  const page = (to: number) => { const n = new URLSearchParams(params); n.set('offset', String(to)); setParams(n); };

  return (
    <>
      <div className="flex h-full flex-col print:block print:h-auto">
        {/* 1 · In the dark top bar, beside the bold "Orders": what needs a look, then period, search, filters, columns, view. */}
        <TopBarSlot>
          {c && (c.earlier_open > 0 || carry || c.ai_drafts > 0 || c.unallocated > 0 || c.follow_ups_due > 0) && (
            <div className="mr-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              {c.earlier_open > 0 && (
                <button type="button" onClick={() => update((n) => n.set('carry', 'true'))} className="text-sky-300/80 hover:text-sky-300 hover:underline"
                  title={`${c.earlier_open} order${c.earlier_open > 1 ? 's' : ''} placed before ${periodLabel(range)} still need work. Click to include them`}>
                  ↺ {c.earlier_open}<span className="hidden min-[1400px]:inline"> earlier · <b>include</b></span>
                </button>
              )}
              {carry && <button type="button" onClick={() => update((n) => n.delete('carry'))} className="text-sky-300/80 hover:text-sky-300 hover:underline">↺<span className="hidden min-[1400px]:inline"> With earlier open ·</span> <b>hide</b></button>}
              {c.ai_drafts > 0 && <Link to="/orders?status=draft&range=all" title="Orders the AI drafted, waiting for you to approve" className="text-brand-onDark/80 hover:underline">✦ {c.ai_drafts}<span className="hidden min-[1400px]:inline"> AI draft{c.ai_drafts > 1 ? 's' : ''}</span></Link>}
              {c.unallocated > 0 && (
                <Link to="/orders?stage=to_confirm&range=all" title={`${c.unallocated} order${c.unallocated > 1 ? 's' : ''} taken without the stock to cover them${c.unallocated_stock_in ? `; stock is in for ${c.unallocated_stock_in}` : ''}`} className={clsx('hover:underline', c.unallocated_stock_in ? 'text-brand-onDark/80' : 'text-amber-300/80')}>
                  ◇ {c.unallocated}<span className="hidden min-[1400px]:inline"> need{c.unallocated === 1 ? 's' : ''} stock{c.unallocated_stock_in ? ` · ${c.unallocated_stock_in} ready` : ''}</span>
                </Link>
              )}
              {c.follow_ups_due > 0 && <Link to="/orders?flagged=true&range=all" title="Flagged orders due for a follow-up" className="text-red-400/80 hover:underline">⚑ {c.follow_ups_due}<span className="hidden min-[1400px]:inline"> follow-up{c.follow_ups_due > 1 ? 's' : ''}</span></Link>}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <UnitSwitch value={range} onChange={setRange} />
            <DateRangeNav value={range} onChange={setRange} />
            <form role="search" onSubmit={(e) => { e.preventDefault(); update((n) => (q ? n.set('q', q) : n.delete('q'))); }} className="relative">
              <svg viewBox="0 0 20 20" className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 4 4" /></svg>
              {/* One fixed width, typing or not, so nothing beside it moves. */}
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search orders" aria-label="Search by #number, name, phone or consignment"
                title="Search by #number, name, phone or consignment"
                className={clsx('h-8 w-40 rounded-lg border pl-8 pr-7 2xl:w-52 text-[13px] text-zinc-200 outline-none transition-colors placeholder:text-zinc-500 focus:border-brand-lime/60 focus:bg-white/10',
                  params.get('q') ? 'border-brand-lime/60 bg-white/10' : 'border-white/[0.06] bg-white/[0.04] hover:bg-white/[0.08]')} />
              {params.get('q') && (
                <button type="button" aria-label="Clear search" onClick={() => { setQ(''); update((n) => n.delete('q')); }}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded px-1 text-xs text-zinc-400 hover:text-white">✕</button>
              )}
            </form>
            {/* Filters: a fixed icon; how many are on shows as a badge on its corner (it doesn't widen the button). */}
            <button type="button" onClick={() => setFiltersOpen(true)} title={active ? `Filters (${active} on)` : 'Filters'} aria-label="Filters"
              className={clsx('relative flex h-8 w-8 items-center justify-center rounded-lg transition',
                active ? 'bg-brand-lime/15 text-brand-onDark' : 'text-zinc-400 hover:bg-white/10 hover:text-zinc-200')}>
              <FilterIcon />
              {active > 0 && <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-lime px-1 text-[10px] font-bold tabular-nums text-brand-limeFg">{active}</span>}
            </button>
            <ColumnsMenu hidden={hiddenCols} onToggle={toggleCol} stage={stage} disabled={view !== 'list'} />
            <ViewSwitch value={view} onChange={setView} cols={cardCols} onCycle={cycleCols} />
          </div>
        </TopBarSlot>

        {/* 2 · The stage band: the row you work from. What each stage means is in its tab's tooltip. */}
        <div className="flex shrink-0 items-stretch gap-3 border-b border-line bg-white px-4 md:px-8 print:hidden">
          {issue ? (
            <>
              <button type="button" onClick={() => setStage('to_confirm')} title="Back to the order stages"
                className="flex shrink-0 items-center gap-1 self-center rounded-lg px-2 py-1.5 text-[13px] font-medium text-ink-mute transition hover:bg-slate-100 hover:text-ink">
                <span aria-hidden>←</span> Orders</button>
              <span className="my-3 w-px shrink-0 bg-line" aria-hidden />
              <TabStrip value={issue} onChange={setIssue} tabs={ISSUE_VIEWS.map((v) => ({ value: v.value, label: v.label, dot: v.dot, title: v.help,
                count: c?.issues?.[v.value] ?? null }))} />
            </>
          ) : (
            <TabStrip value={stage} onChange={setStage} tabs={tabs.map((t) => ({ ...t,
              title: t.value === 'all' ? `Every order placed in ${periodLabel(range)}` : STAGES.find((x) => x.value === t.value)?.help }))} />
          )}
          {/* Issues: flags, returns, exchanges, cancellations. The badge is what needs action now. */}
          <button type="button" onClick={() => (issue ? setStage('to_confirm') : setIssue('open'))} aria-pressed={!!issue}
            title={issue ? 'Back to the order stages' : `Issues: flags, returns, exchanges and cancellations${c?.issues?.open ? ` · ${c.issues.open} need action` : ''}`}
            className={clsx('relative flex h-8 shrink-0 items-center gap-1.5 self-center rounded-lg border px-3 text-sm font-medium transition',
              issue ? 'border-obsidian bg-obsidian text-white' : 'border-line bg-white text-ink hover:bg-slate-50')}>
            <span className={issue ? 'text-red-300' : 'text-red-500'} aria-hidden>⚑</span> Issues
            {!!c?.issues?.open && <span className="min-w-[1.25rem] rounded-full bg-red-500 px-1.5 text-center text-[11px] font-bold leading-[18px] tabular-nums text-white">{c.issues.open}</span>}
          </button>
          {can('orders:write') && (
            <Button variant="primary" className="h-8 shrink-0 self-center px-3" title="New order (N)" onClick={newOrder}><span className="text-base leading-none">+</span> New order</Button>
          )}
        </div>

        {chips.length > 0 && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-4 pt-3 md:px-8 print:hidden">
            {chips.map((x) => (
              <button key={x.key} type="button" onClick={() => setFilters(x.remove(filters))}
                className="inline-flex items-center gap-1.5 rounded-full border border-brand-border bg-brand-soft py-0.5 pl-2.5 pr-1.5 text-xs font-medium text-brand-dark transition hover:bg-[#E8F8CC]">
                {x.label}<span className="text-brand-dark/60" aria-label={`Remove ${x.label}`}>✕</span>
              </button>
            ))}
            <button type="button" onClick={() => setFilters(EMPTY)} className="ml-1 text-xs font-medium text-ink-mute hover:text-ink">Clear all</button>
          </div>
        )}

        {/* 3 · The orders: they scroll; everything above stays put. */}
        <div className="relative flex min-h-0 flex-1 flex-col print:hidden">
            {/* The space for the selection bar is kept above the headings: empty until orders are ticked, then their
                actions appear in it, so nothing moves and nothing covers the list. */}
            <div className="shrink-0">
            {/* The selection bar is always here: just "Select all" until orders are ticked, then their actions. Edge to
                edge like the rows, so its tick box sits right above theirs. */}
            {can('orders:write') && !!orders.length && (
                  <div className={clsx('flex min-h-[2.75rem] w-full flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-line px-4 py-1.5 transition-colors md:px-8',
                    sel.size ? 'bg-brand-soft/70' : 'bg-white')}>
                <label className="flex cursor-pointer items-center gap-2.5 pr-1 text-sm">
                  <input ref={selectAllBox} type="checkbox" className="h-4 w-4 cursor-pointer accent-brand" aria-label="Select all on this page"
                    checked={allChosen} onChange={(e) => viewProps.onSelectAll(e.target.checked)} />
                  {sel.size ? <span className="font-semibold">{sel.size} selected</span> : <span className="text-ink-mute">Select all</span>}
                </label>
                {sel.size > 0 && <>
                {actions.some((a) => a.courier) && (
                  <span className="w-32"><Select aria-label="Courier" value={courier} onChange={(e) => setCourier(e.target.value)} className="!h-8 !py-0 !pl-2.5 text-[13px] leading-8">
                    <option value="steadfast">Steadfast</option><option value="redx">RedX</option><option value="pathao">Pathao</option>
                  </Select></span>
                )}
                {actions.map((a) => (
                  <Button key={a.label} size="sm" variant={a.primary ? 'primary' : 'secondary'} className="h-8 px-3" loading={bulk.isPending && bulk.variables?.action === a.action && (bulk.variables?.courier === 'manual') === !!a.noCourier}
                    onClick={() => a.action === 'hold' ? setHolding({ orders: chosen, ticked: true })
                      : (a.action !== 'cancel' || confirm(`Cancel ${sel.size} order(s)? Their stock is released.`)) && bulk.mutate({ action: a.action, courier: a.noCourier ? 'manual' : a.courier ? courier : undefined })}>{a.label}</Button>
                ))}
                {packable && <Button size="sm" className="h-8 px-3" onClick={() => setPacking(true)}>Packing list</Button>}
                <Button size="sm" className="h-8 px-3" onClick={() => setFlagOpen(true)}>⚑ Flag</Button>
                {['to_confirm', 'to_pack', 'to_ship', 'courier_booked'].includes(stage) && <Button size="sm" className="h-8 px-3" onClick={() => setPrinting(chosen)}>Print packing slips</Button>}
                <Button size="sm" variant="ghost" className="ml-auto h-8 px-3" onClick={() => setSel(new Set())}>Clear</Button>
                </>}
              </div>
            )}
            </div>
            {/* What a bulk action or a tracking link did: a note at the bottom that stays until dismissed. */}
            {(result || note || bulk.error) && (
              <div className="pointer-events-none absolute inset-x-0 bottom-5 z-20 flex flex-col items-center gap-2 px-4">
                {bulk.error && <div className="pointer-events-auto max-w-xl rounded-xl bg-red-600 px-4 py-2.5 text-sm text-white shadow-lg">{(bulk.error as Error).message}</div>}
                {result && (
                  <div className={clsx('pointer-events-auto max-w-xl rounded-xl px-4 py-2.5 text-sm shadow-lg', result.failed ? 'bg-amber-50 text-amber-900 ring-1 ring-amber-200' : 'bg-obsidian text-obsidian-fg')}>
                    <div className="flex items-center gap-3"><b className="font-semibold">{result.ok} done{result.failed ? `, ${result.failed} not done` : ''}</b>
                      <button onClick={() => setResult(null)} aria-label="Dismiss" className="ml-auto opacity-60 hover:opacity-100">✕</button></div>
                    {result.results.filter((r) => !r.ok).map((r) => <div key={r.id} className="mt-0.5 text-xs">#{orders.find((o) => o.id === r.id)?.display_id ?? r.id}: {r.message}</div>)}
                  </div>
                )}
                {note && (
                  <div className={clsx('pointer-events-auto flex max-w-xl items-center gap-3 rounded-xl px-4 py-2.5 text-sm shadow-lg', note.ok ? 'bg-obsidian text-obsidian-fg' : 'bg-amber-50 text-amber-900 ring-1 ring-amber-200')}>
                    {note.text}<button onClick={() => setNote(null)} aria-label="Dismiss" className="ml-auto opacity-60 hover:opacity-100">✕</button>
                  </div>
                )}
              </div>
            )}

            {view === 'list' && !!orders.length && <OrderListHeader {...viewProps} />}
            <div className={clsx('min-h-0 flex-1 overflow-auto pb-20 [scrollbar-gutter:stable]', view === 'list' && orders.length ? 'bg-white' : 'px-4 pt-5 md:px-8')}>
            {stage === 'settled' && c && (
              <div className={clsx('mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4', view === 'list' && orders.length > 0 && 'bg-canvas px-4 pb-3 md:px-8')}>
                <Stat label="Settled orders" value={c.settled.orders} />
                <Stat label="Revenue" value={taka(c.settled.revenue)} hint="Money in, less refunds" />
                <Stat label="Courier charges" value={taka(c.settled.courier_charges)} />
                <Stat label="After courier" value={taka(c.settled.revenue - c.settled.courier_charges)} tone="good" />
              </div>
            )}

            {list.isLoading ? <Card><Spinner /></Card> : !orders.length ? (
              <Card>
                <Empty title="Nothing here">
                  {issue === 'open' ? 'Nothing needs action: no open flags, nothing coming back, no exchange on its way.'
                    : range ? <>No {issue ? ISSUE_VIEWS.find((v) => v.value === issue)!.label.toLowerCase() : `orders ${stage === 'all' ? '' : 'in this stage '}`} in {periodLabel(range)}. <button className="font-medium text-brand hover:underline" onClick={() => setRange(null)}>Look at all time</button></> : 'No orders match.'}
                </Empty>
              </Card>
            ) : view === 'list' ? (
              <OrderList {...viewProps} />
            ) : (
              <OrderCards {...viewProps} cols={cardCols} />
            )}
            {!!list.data && list.data.count > PAGE && (
              <div className="flex items-center justify-end gap-2 px-4 pt-3 text-sm text-ink-mute md:px-8">
                <span className="tabular-nums">{offset + 1}–{offset + orders.length} of {list.data.count}</span>
                <Button size="sm" disabled={!offset} onClick={() => page(Math.max(0, offset - PAGE))}>Previous</Button>
                <Button size="sm" disabled={offset + PAGE >= list.data.count} onClick={() => page(offset + PAGE)}>Next</Button>
              </div>
            )}
            </div>
        </div>
        <ResolveModal order={resolving?.o ?? null} mode={resolving?.mode} canDelete={can('orders:delete_order')} onClose={() => setResolving(null)}
          onDone={() => { setResolving(null); refreshAll(); }} />
        <PackingListModal open={packing} orders={packOrders} skipped={chosen.length - packOrders.length} onClose={() => setPacking(false)} onPrint={() => setPrintList(packOrders)} />
        <FlagModal open={flagOpen} onClose={() => setFlagOpen(false)} onSave={(flag) => { bulk.mutate({ action: 'flag', flag }); setFlagOpen(false); }} />
        <HoldModal orders={holding?.orders ?? null} onClose={() => setHolding(null)} busy={bulk.isPending}
          onSave={(reason) => { bulk.mutate(holding!.ticked ? { action: 'hold', reason } : { action: 'hold', reason, ids: holding!.orders.map((o) => o.id) }); setHolding(null); }} />
        <DeliveryTimingModal order={timingFor} onClose={() => setTimingFor(null)} busy={timing.isPending} error={timing.error} onSave={(b) => timing.mutate(b)} />
        <SettleModal order={settling} onClose={() => setSettling(null)} busy={settle.isPending} error={settle.error}
          onSettle={(fees) => settling && settle.mutate({ id: settling.id, fees })} />
        <FilterDialog open={filtersOpen} value={filters} base={base} onClose={() => setFiltersOpen(false)} onApply={(f) => { setFilters(f); setFiltersOpen(false); }} />
      </div>
      {printing && store.data && <PackingSlips orders={printing} store={store.data.settings.store} />}
      {printList && <PackingListPrint orders={printList} store={store.data?.settings.store.name ?? ''} />}
    </>
  );
}

export function FlagModal({ open, onClose, onSave }: { open: boolean; onClose: () => void; onSave: (f: { type: string; note?: string; follow_up_on?: string }) => void }) {
  const types = useQuery({ queryKey: ['settings', 'orders'], queryFn: () => api<{ orders: { flag_types: { key: string; name: string }[] } }>('/admin/settings/orders'), enabled: open });
  const [f, setF] = useState({ type: '', note: '', follow_up_on: '' });
  return (
    <Modal open={open} onClose={onClose} title="Flag for follow-up" footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" disabled={!f.type}
      onClick={() => onSave({ type: f.type, note: f.note || undefined, follow_up_on: f.follow_up_on || undefined })}>Flag</Button></>}>
      <div className="space-y-3">
        <Field label="What's wrong"><Select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })}><option value="">Choose…</option>{types.data?.orders.flag_types.map((t) => <option key={t.key} value={t.key}>{t.name}</option>)}</Select></Field>
        <Field label="Note"><Textarea value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
        <Field label="Follow up on" hint="Optional: the day to come back to it"><Input type="date" value={f.follow_up_on} onChange={(e) => setF({ ...f, follow_up_on: e.target.value })} /></Field>
      </div>
    </Modal>
  );
}

