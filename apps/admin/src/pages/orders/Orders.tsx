// The orders page: one period (this month by default), one search and one set of filters on top, and the stage
// tabs under them, counted for that same period. "All" lists every order of the period; each stage tab is a work
// queue (oldest waiting first) where many orders can be selected and moved on at once.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { DateRangeNav, UnitSwitch } from '../../components/DateRange.tsx';
import { Button, Card, Empty, ErrorNote, Field, Input, Modal, Select, Spinner, Stat, Textarea, clsx } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { isDate, periodLabel, thisMonth, type Range } from '../../lib/dates.ts';
import { taka, waited } from '../../lib/format.ts';
import { EMPTY, FILTER_KEYS, FilterDialog, FilterIcon, countFilters, filterChips, filterQuery, readFilters, type Filters } from './OrderFilters.tsx';
import { PackingListModal, PackingListPrint, ResolveModal, RowAction, type PickLine, type Step } from './OrderModals.tsx';
import { OrderCards, OrderList, STAGE_STYLE, ViewSwitch, useOrderView } from './OrderViews.tsx';
import { CHARGE_TABS, CONSIGNMENT_TABS, PackingSlips, STAGES, SettleModal, WHEN_USED, type OrderCard } from './shared.tsx';

type Counts = {
  stages: Record<string, { count: number; on_hold: number; oldest_waiting_minutes: number | null }>; total: number; earlier_open: number;
  settled: { orders: number; revenue: number; courier_charges: number };
  flags_open: number; follow_ups_due: number; ai_drafts: number; unallocated: number; unallocated_stock_in: number;
};
type BulkResult = { ok: number; failed: number; results: { id: string; ok: boolean; message?: string }[] };

const PAGE = 50;

// Bulk actions per tab. courier: uses the courier picked beside the buttons. noCourier: packs without one.
const ACTIONS: Record<string, { action: string; label: string; primary?: boolean; courier?: boolean; noCourier?: boolean }[]> = {
  flagged: [{ action: 'resolve_flags', label: 'Back to work', primary: true }, { action: 'cancel', label: 'Cancel' }],
  to_confirm: [{ action: 'confirm', label: 'Confirm', primary: true }, { action: 'allocate', label: 'Allocate stock' }, { action: 'hold', label: 'Hold' }, { action: 'cancel', label: 'Cancel' }],
  in_production: [{ action: 'hold', label: 'Hold' }],
  to_pack: [{ action: 'pack', label: 'Book courier', primary: true, courier: true }, { action: 'pack', label: 'Mark as packed', noCourier: true }, { action: 'hold', label: 'Hold' }],
  to_ship: [{ action: 'book', label: 'Book courier', primary: true, courier: true }, { action: 'ship', label: 'Dispatched' }],
  courier_booked: [{ action: 'ship', label: 'Dispatched', primary: true }, { action: 'send_tracking', label: 'Send tracking link' }],
  in_transit: [{ action: 'deliver', label: 'Mark delivered', primary: true }, { action: 'send_tracking', label: 'Send tracking link' }],
  delivered: [{ action: 'settle', label: 'Settle at shown charges', primary: true }],
  returning: [{ action: 'settle', label: 'Settle at shown charges' }],
  settled: [], all: [],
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
  const stage = params.get('stage') ?? 'all';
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
  const setStage = (s: string) => update((n) => (s === 'all' ? n.delete('stage') : n.set('stage', s)));
  const active = countFilters(filters);
  const chips = filterChips(filters);

  // What the list and the tab counts share; the filter dialog's live count uses the same base.
  const base: Record<string, string> = { ...(params.get('q') ? { q: params.get('q')! } : {}), ...(range ?? {}), ...(carry ? { carry: 'true' } : {}) };
  const shared = { ...base, ...filterQuery(filters) };
  const counts = useQuery({ queryKey: ['processing', shared], queryFn: () => api<Counts>('/admin/orders/processing', { query: shared }), placeholderData: (prev) => prev });
  const query = { ...shared, ...(stage !== 'all' ? { stage, sort: stage === 'settled' ? 'newest' : 'waiting' } : {}) };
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
  // Whether the stage pills run past the right edge (then the row fades out there, to show it scrolls).
  const stageRow = useRef<HTMLDivElement>(null);
  const [stagesCut, setStagesCut] = useState(false);
  const measureStages = () => { const el = stageRow.current; if (el) setStagesCut(el.scrollLeft + el.clientWidth < el.scrollWidth - 2); };
  useLayoutEffect(() => { measureStages(); window.addEventListener('resize', measureStages); return () => window.removeEventListener('resize', measureStages); });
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
  const [resolving, setResolving] = useState<OrderCard | null>(null);
  const [packing, setPacking] = useState(false);
  const [printList, setPrintList] = useState<{ lines: PickLine[]; orders: number[] } | null>(null);
  useEffect(() => { if (printList) { const t = setTimeout(() => { window.print(); setPrintList(null); }, 50); return () => clearTimeout(t); } }, [printList]);
  const nav = useNavigate();

  const actions = ACTIONS[stage] ?? [];
  const consignment = CONSIGNMENT_TABS.includes(stage);
  const charges = CHARGE_TABS.includes(stage);
  const c = counts.data;
  // Stage pills: All, then each stage (In production, Packed and Coming back only while they hold orders).
  const tabs = [
    { value: 'all', label: 'All', count: c?.total ?? null, dot: null as string | null },
    ...STAGES.filter((s) => !WHEN_USED.includes(s.value) || stage === s.value || (c?.stages[s.value]?.count ?? 0) > 0)
      .map((s) => ({ value: s.value as string, label: s.label as string, count: c?.stages[s.value]?.count ?? null, dot: STAGE_STYLE[s.value]?.dot ?? null })),
  ];
  const oldest = stage !== 'all' && stage !== 'settled' ? c?.stages[stage]?.oldest_waiting_minutes : null;
  const toggle = (id: string, v: boolean) => setSel((s) => { const n = new Set(s); if (v) n.add(id); else n.delete(id); return n; });
  // Each order's next step, from its own stage (so the All tab shows the right one on every row); the rest in "⋯".
  const busyId = bulk.isPending ? bulk.variables?.ids?.[0] : sendTracking.isPending ? sendTracking.variables : null;
  const one = (o: OrderCard, action: string, extra: Record<string, unknown> = {}) => bulk.mutate({ action, ids: [o.id], ...extra });
  const COURIER: Record<string, string> = { steadfast: 'Steadfast', redx: 'RedX', pathao: 'Pathao' };
  const otherCouriers = (o: OrderCard, action: string): Step[] => Object.keys(COURIER).filter((x) => x !== courier)
    .map((x) => ({ label: `Book with ${COURIER[x]}`, run: () => one(o, action, { courier: x }) }));
  const onTheRoad = (o: OrderCard) => o.parcels.some((p) => p.status === 'packed' || p.status === 'shipped');
  const booked = (o: OrderCard) => o.parcels.some((p) => p.consignment_id && (p.status === 'packed' || p.status === 'shipped'));
  const stepsFor = (o: OrderCard): Step[] => {
    const open: Step = { label: 'Open', run: () => nav(`/orders/${o.id}`) };
    if (!can('orders:write')) return [open];
    const hold: Step = { label: o.on_hold ? 'Release hold' : 'Hold', run: () => one(o, o.on_hold ? 'release_hold' : 'hold') };
    const flag: Step = { label: '⚑ Flag', run: () => { setSel(new Set([o.id])); setFlagOpen(true); } };
    const cancel: Step = { label: 'Cancel order', danger: true, run: () => { if (confirm(`Cancel order #${o.display_id}? Its stock is released.`)) one(o, 'cancel'); } };
    const settleIt: Step = { label: 'Settle', disabled: onTheRoad(o), hint: onTheRoad(o) ? 'A parcel is still with the courier' : undefined, run: () => { settle.reset(); setSettling(o); } };
    const track: Step = { label: o.tracking_sent_at ? 'Resend tracking link' : 'Send tracking link', disabled: !booked(o),
      hint: `SMS to ${o.customer_phone}${o.conversation_id ? ' and a message in their chat' : ''}`, run: () => sendTracking.mutate(o.id) };
    switch (o.stage) {
      case 'flagged': return [{ label: 'Resolve', run: () => setResolving(o) }, open];
      case 'to_confirm': return o.unallocated > 0 && !o.stock_in
        ? [{ label: 'Needs stock', disabled: true, hint: 'Not in stock yet: confirm it once the stock comes in', run: () => {} }, hold, flag, cancel]
        : [{ label: 'Confirm', run: () => one(o, 'confirm') }, hold, flag, cancel];
      case 'in_production': return [{ label: 'Mark ready', run: () => one(o, 'ready') }, hold, flag, cancel];
      case 'to_pack': return [{ label: `Book ${COURIER[courier] ?? 'courier'}`, run: () => one(o, 'pack', { courier }) }, ...otherCouriers(o, 'pack'),
        { label: 'Mark as packed', run: () => one(o, 'pack', { courier: 'manual' }) }, hold, flag];
      case 'to_ship': return [{ label: `Book ${COURIER[courier] ?? 'courier'}`, run: () => one(o, 'book', { courier }) }, ...otherCouriers(o, 'book'),
        { label: 'Dispatched', run: () => one(o, 'ship') }, flag];
      case 'courier_booked': return [{ label: 'Dispatched', run: () => one(o, 'ship') }, track, flag];
      case 'in_transit': return [{ label: 'Delivered', run: () => one(o, 'deliver') }, track, flag];
      case 'delivered': return [settleIt, open];
      case 'returning': return o.parcels.some((p) => p.status === 'returning')
        ? [{ label: 'Received back', hint: 'Back on the shelf; the order is cancelled', run: () => one(o, 'receive_return', { then: 'cancel' }) },
          { label: 'Received, send again', run: () => one(o, 'receive_return', { then: 'resend' }) }, ...(o.settled_at ? [] : [{ ...settleIt, label: 'Settle return charge' }]), open]
        : [settleIt, open];
      default: return [open];
    }
  };
  const viewProps = {
    orders, selected: sel, showStage: stage === 'all', consignment, charges,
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
      <div className="space-y-3.5 print:hidden">
        {/* One header row: the title and what needs a look on the left; period, search, filters, view and New order on
            the right (they wrap under the title on narrow screens). */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
            <h1 className="text-base font-semibold tracking-tight">Orders</h1>
            {c && (c.earlier_open > 0 || carry || c.ai_drafts > 0 || c.unallocated > 0 || c.follow_ups_due > 0) && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                {c.earlier_open > 0 && (
                  <button type="button" onClick={() => update((n) => n.set('carry', 'true'))} className="text-sky-700 hover:underline"
                    title={`${c.earlier_open} order${c.earlier_open > 1 ? 's' : ''} placed before ${periodLabel(range)} still need work. Click to include them`}>
                    ↺ {c.earlier_open}<span className="hidden min-[1400px]:inline"> earlier · <b>include</b></span>
                  </button>
                )}
                {carry && <button type="button" onClick={() => update((n) => n.delete('carry'))} className="text-sky-700 hover:underline">↺<span className="hidden min-[1400px]:inline"> With earlier open ·</span> <b>hide</b></button>}
                {c.ai_drafts > 0 && <Link to="/orders?status=draft&range=all" title="Orders the AI drafted, waiting for you to approve" className="text-brand-dark hover:underline">✦ {c.ai_drafts}<span className="hidden min-[1400px]:inline"> AI draft{c.ai_drafts > 1 ? 's' : ''}</span></Link>}
                {c.unallocated > 0 && (
                  <Link to="/orders?stage=to_confirm&range=all" title={`${c.unallocated} order${c.unallocated > 1 ? 's' : ''} taken without the stock to cover them${c.unallocated_stock_in ? `; stock is in for ${c.unallocated_stock_in}` : ''}`} className={clsx('hover:underline', c.unallocated_stock_in ? 'text-[#3F7A0A]' : 'text-amber-700')}>
                    ◇ {c.unallocated}<span className="hidden min-[1400px]:inline"> need{c.unallocated === 1 ? 's' : ''} stock{c.unallocated_stock_in ? ` · ${c.unallocated_stock_in} ready` : ''}</span>
                  </Link>
                )}
                {c.follow_ups_due > 0 && <Link to="/orders?flagged=true&range=all" title="Flagged orders due for a follow-up" className="text-red-600 hover:underline">⚑ {c.follow_ups_due}<span className="hidden min-[1400px]:inline"> follow-up{c.follow_ups_due > 1 ? 's' : ''}</span></Link>}
              </div>
            )}
          </div>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
            <UnitSwitch value={range} onChange={setRange} />
            <DateRangeNav value={range} onChange={setRange} />
            <form role="search" onSubmit={(e) => { e.preventDefault(); update((n) => (q ? n.set('q', q) : n.delete('q'))); }} className="relative">
              <svg viewBox="0 0 20 20" className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-ink-faint" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="8.5" cy="8.5" r="5.5" /><path d="m13 13 4 4" /></svg>
              {/* Narrow until used: it widens while you type, and stays wide while a search is on. */}
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search by #number, name, phone or consignment"
                title="Search by #number, name, phone or consignment"
                className={clsx('h-7 rounded-lg border pl-7 text-xs outline-none transition-[width,background-color] duration-200 placeholder:text-ink-faint focus:w-60 focus:border-brand focus:bg-white focus:ring-2 focus:ring-brand-lime/25',
                  params.get('q') ? 'w-52 border-brand bg-white pr-7' : 'w-32 border-transparent bg-slate-100 pr-2 hover:bg-slate-200/70 xl:w-40')} />
              {params.get('q') && (
                <button type="button" aria-label="Clear search" onClick={() => { setQ(''); update((n) => n.delete('q')); }}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded px-1 text-xs text-ink-mute hover:text-ink">✕</button>
              )}
            </form>
            <button type="button" onClick={() => setFiltersOpen(true)} title="Filters"
              className={clsx('flex h-7 items-center gap-1 rounded-lg px-1.5 text-xs font-medium transition',
                active ? 'bg-brand-soft text-brand-dark' : 'text-ink-mute hover:bg-slate-100 hover:text-ink')}>
              <FilterIcon /><span className="sr-only 2xl:not-sr-only">Filters</span>
              {active > 0 && <span className="rounded-full bg-brand-lime px-1.5 text-[11px] font-bold tabular-nums text-brand-limeFg">{active}</span>}
            </button>
            <ViewSwitch value={view} onChange={setView} />
            {can('orders:write') && <Link to="/orders/new"><Button variant="primary" className="h-7 px-2.5 text-xs">+ New order</Button></Link>}
          </div>
        </div>

        {chips.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {chips.map((x) => (
              <button key={x.key} type="button" onClick={() => setFilters(x.remove(filters))}
                className="inline-flex items-center gap-1.5 rounded-full border border-brand-border bg-brand-soft py-0.5 pl-2.5 pr-1.5 text-xs font-medium text-brand-dark transition hover:bg-[#E8F8CC]">
                {x.label}<span className="text-brand-dark/60" aria-label={`Remove ${x.label}`}>✕</span>
              </button>
            ))}
            <button type="button" onClick={() => setFilters(EMPTY)} className="ml-1 text-xs font-medium text-ink-mute hover:text-ink">Clear all</button>
          </div>
        )}

        {/* Stages, in one row. What each one means is in its tooltip, and in the ⓘ for the open one. */}
        <div className="flex items-center gap-2">
          <div ref={stageRow} role="tablist" aria-label="Stages" onScroll={measureStages}
            className={clsx('flex min-w-0 flex-1 gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
              stagesCut && '[mask-image:linear-gradient(to_right,black_calc(100%-3rem),transparent)]')}>
            {tabs.map((t) => {
              const on = stage === t.value;
              return (
                <button key={t.value} type="button" role="tab" aria-selected={on} onClick={() => setStage(t.value)}
                  title={t.value === 'all' ? `Every order placed in ${periodLabel(range)}` : STAGES.find((s) => s.value === t.value)?.help}
                  className={clsx('flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border py-1 pl-2 pr-1 text-[13px] transition',
                    on ? 'border-obsidian bg-obsidian font-semibold text-obsidian-fg' : 'border-line bg-white text-ink-soft hover:border-slate-300 hover:text-ink',
                    !on && t.count === 0 && 'text-ink-faint')}>
                  {t.dot && <span className={clsx('h-1.5 w-1.5 rounded-full', t.dot, !on && 'hidden min-[1400px]:inline-block', !on && t.count === 0 && 'opacity-40')} />}
                  {t.label}
                  <span className={clsx('ml-0.5 min-w-[1.25rem] rounded-full px-1 text-center text-[11px] font-semibold tabular-nums',
                    on ? 'bg-brand-lime text-brand-limeFg' : t.count ? 'bg-slate-100 text-ink-soft' : 'text-ink-faint')}>{t.count ?? '·'}</span>
                </button>
              );
            })}
          </div>
          {!!oldest && <span className="shrink-0 text-xs tabular-nums text-ink-mute" title="How long the oldest order in this stage has waited">⏱ {waited(oldest)}</span>}
          <StageInfo text={stage === 'all' ? `Every order placed in ${periodLabel(range)}, newest first.` : STAGES.find((s) => s.value === stage)?.help ?? ''} />
        </div>

        {stage === 'settled' && c && (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label="Settled orders" value={c.settled.orders} />
            <Stat label="Revenue" value={taka(c.settled.revenue)} hint="Money in, less refunds" />
            <Stat label="Courier charges" value={taka(c.settled.courier_charges)} />
            <Stat label="After courier" value={taka(c.settled.revenue - c.settled.courier_charges)} tone="good" />
          </div>
        )}

        <div className="grid items-start gap-5">
          <div className="min-w-0 space-y-3">
            {/* Space kept for the selection bar, so ticking an order doesn't move the list. The bar shows only while orders
                are ticked; otherwise the space holds the last result (a bulk action, a tracking link), if any. */}
            {!!orders.length && (
              <div className="pointer-events-none sticky top-11 z-10 min-h-[3rem]">
                {sel.size > 0 && can('orders:write') ? (
                  <div className="pointer-events-auto flex min-h-[3rem] flex-wrap items-center gap-x-2 gap-y-1.5 rounded-xl border border-brand/40 bg-white/95 px-3 py-1.5 shadow-md ring-1 ring-brand-lime/30 backdrop-blur">
                    <input ref={selectAllBox} type="checkbox" className="h-4 w-4 cursor-pointer accent-brand" aria-label="Select all on this page"
                      checked={allChosen} onChange={(e) => viewProps.onSelectAll(e.target.checked)} />
                    <span className="pr-1 text-sm font-semibold">{sel.size} selected</span>
                    {actions.some((a) => a.courier) && (
                      <span className="w-32"><Select aria-label="Courier" value={courier} onChange={(e) => setCourier(e.target.value)} className="h-8 py-1 text-[13px]">
                        <option value="steadfast">Steadfast</option><option value="redx">RedX</option><option value="pathao">Pathao</option>
                      </Select></span>
                    )}
                    {actions.map((a) => (
                      <Button key={a.label} size="sm" variant={a.primary ? 'primary' : 'secondary'} className="h-8 px-3" loading={bulk.isPending && bulk.variables?.action === a.action && (bulk.variables?.courier === 'manual') === !!a.noCourier}
                        onClick={() => (a.action !== 'cancel' || confirm(`Cancel ${sel.size} order(s)? Their stock is released.`)) && bulk.mutate({ action: a.action, courier: a.noCourier ? 'manual' : a.courier ? courier : undefined })}>{a.label}</Button>
                    ))}
                    {packable && <Button size="sm" className="h-8 px-3" onClick={() => setPacking(true)}>Packing list</Button>}
                    <Button size="sm" className="h-8 px-3" onClick={() => setFlagOpen(true)}>⚑ Flag</Button>
                    {['to_confirm', 'to_pack', 'to_ship', 'courier_booked'].includes(stage) && <Button size="sm" className="h-8 px-3" onClick={() => setPrinting(chosen)}>Print packing slips</Button>}
                    <Button size="sm" variant="ghost" className="ml-auto h-8 px-3" onClick={() => setSel(new Set())}>Clear</Button>
                  </div>
                ) : (result || note) ? (
                  <div className="flex min-h-[3rem] flex-wrap items-center gap-2">
                    {result && (
                      <span className={clsx('pointer-events-auto inline-flex items-center gap-2 rounded-lg px-2.5 py-1 text-xs font-medium', result.failed ? 'bg-amber-50 text-amber-800' : 'bg-[#EAF9D6] text-[#2F5B06]')}>
                        {result.ok} done{result.failed ? `, ${result.failed} not done` : ''}
                        <button onClick={() => setResult(null)} aria-label="Dismiss" className="opacity-60 hover:opacity-100">✕</button>
                      </span>
                    )}
                    {note && (
                      <span className={clsx('pointer-events-auto inline-flex items-center gap-2 rounded-lg px-2.5 py-1 text-xs font-medium', note.ok ? 'bg-[#EAF9D6] text-[#2F5B06]' : 'bg-amber-50 text-amber-800')}>
                        {note.text}
                        <button onClick={() => setNote(null)} aria-label="Dismiss" className="opacity-60 hover:opacity-100">✕</button>
                      </span>
                    )}
                  </div>
                ) : null}
              </div>
            )}
            {bulk.error && <ErrorNote error={bulk.error} />}
            {result && result.failed > 0 && (
              <div className="rounded-xl border border-amber-200 bg-amber-50/60 px-3 py-2 text-sm text-amber-900">
                {result.results.filter((r) => !r.ok).map((r) => <div key={r.id}>#{orders.find((o) => o.id === r.id)?.display_id ?? r.id}: {r.message}</div>)}
              </div>
            )}

            {list.isLoading ? <Card><Spinner /></Card> : !orders.length ? (
              <Card>
                <Empty title="Nothing here">
                  {range ? <>No orders {stage === 'all' ? '' : 'in this stage '}in {periodLabel(range)}. <button className="font-medium text-brand hover:underline" onClick={() => setRange(null)}>Look at all time</button></> : 'No orders match.'}
                </Empty>
              </Card>
            ) : view === 'list' ? (
              <Card padded={false}><OrderList {...viewProps} /></Card>
            ) : (
              <OrderCards {...viewProps} />
            )}
            {!!list.data && list.data.count > PAGE && (
              <div className="flex items-center justify-end gap-2 px-1 text-sm text-ink-mute">
                <span className="tabular-nums">{offset + 1}–{offset + orders.length} of {list.data.count}</span>
                <Button size="sm" disabled={!offset} onClick={() => page(Math.max(0, offset - PAGE))}>Previous</Button>
                <Button size="sm" disabled={offset + PAGE >= list.data.count} onClick={() => page(offset + PAGE)}>Next</Button>
              </div>
            )}
          </div>
        </div>
        <ResolveModal order={resolving} canDelete={can('orders:delete_order')} onClose={() => setResolving(null)}
          onDone={() => { setResolving(null); refreshAll(); }} />
        <PackingListModal open={packing} ids={[...sel]} orderNumbers={chosen.map((o) => o.display_id).sort((a, b) => a - b)} onClose={() => setPacking(false)}
          onPrint={(lines) => setPrintList({ lines, orders: chosen.map((o) => o.display_id).sort((a, b) => a - b) })} />
        <FlagModal open={flagOpen} onClose={() => setFlagOpen(false)} onSave={(flag) => { bulk.mutate({ action: 'flag', flag }); setFlagOpen(false); }} />
        <SettleModal order={settling} onClose={() => setSettling(null)} busy={settle.isPending} error={settle.error}
          onSettle={(fees) => settling && settle.mutate({ id: settling.id, fees })} />
        <FilterDialog open={filtersOpen} value={filters} base={base} onClose={() => setFiltersOpen(false)} onApply={(f) => { setFilters(f); setFiltersOpen(false); }} />
      </div>
      {printing && store.data && <PackingSlips orders={printing} store={store.data.settings.store} />}
      {printList && <PackingListPrint lines={printList.lines} orders={printList.orders} store={store.data?.settings.store.name ?? ''} />}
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

// ⓘ beside the stages: what the open stage means, on hover or focus.
function StageInfo({ text }: { text: string }) {
  if (!text) return null;
  return (
    <span className="group relative shrink-0">
      <button type="button" aria-label="What this stage means" aria-describedby="stage-info"
        className="flex h-7 w-7 items-center justify-center rounded-full text-ink-faint transition hover:bg-slate-100 hover:text-ink focus:bg-slate-100 focus:text-ink focus:outline-none">
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden><circle cx="10" cy="10" r="7.5" /><path d="M10 9v4.5M10 6.5h.01" strokeLinecap="round" /></svg>
      </button>
      <span id="stage-info" role="tooltip"
        className="pointer-events-none invisible absolute right-0 top-full z-30 mt-1.5 w-72 rounded-lg bg-obsidian px-3 py-2 text-xs leading-relaxed text-obsidian-fg opacity-0 shadow-lg transition group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100">
        {text}
      </span>
    </span>
  );
}
