// The Orders page's windows and row buttons: the packing list for the ticked orders (to print or send), and each
// row's action button with its "⋯" menu. (Resolving a flag, returns and exchanges: ResolveModal.tsx.)
import { useEffect, useRef, useState } from 'react';
import { Button, ErrorNote, Input, Modal, Select, Textarea, clsx } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { addDays } from '../../lib/dates.ts';
import { label, taka, todayStr } from '../../lib/format.ts';
import { dayLabel, type Timing } from './timing.ts';

// ---------------------------------------------------------------- the row's action: a main button and a "⋯" menu

export type Step = { label: string; run: () => void; danger?: boolean; disabled?: boolean; hint?: string };

// What each menu choice is, in a word and a line, and where it belongs: another way to take the next step, something
// about this order, or a problem.
type Kind = 'next' | 'order' | 'problem';
const ABOUT: [RegExp, string, Kind, string][] = [
  [/^Book with (.+)/, '⇢', 'next', 'Pack and book this courier'],
  [/^Book /, '⇢', 'next', 'Book the courier for it'],
  [/^Mark as packed/, '▣', 'next', 'Packed for your own delivery: goes to Packed'],
  [/^Dispatched/, '➜', 'next', 'It has left: goes to In transit'],
  [/^Delivered/, '✓', 'next', 'The customer has it'],
  [/^Confirm/, '✓', 'next', 'Confirmed with the customer: goes to To pack'],
  [/^Mark ready/, '✓', 'next', 'Made and ready to pack'],
  [/^(Re)?[Ss]end tracking link/, '✉', 'next', 'SMS the tracking link (and into their chat)'],
  [/^Settle/, '৳', 'next', "Record the courier's actual charge"],
  [/^Received/, '↩', 'next', 'It has arrived back'],
  [/^Resolve/, '⚑', 'next', 'Return, exchange, or close the flag'],
  [/^Edit order/, '✎', 'order', 'Items, customer, address or charges'],
  [/^Return or exchange/, '⇄', 'order', 'Damaged, wrong, exchange, return or compensation'],
  [/^Refused or denied/, '⤺', 'order', 'Refused at the door, or says they never ordered'],
  [/^Open/, '↗', 'order', 'See everything about this order'],
  [/^Delivery timing/, '📅', 'order', 'Early, later, or on a set day'],
  [/^Release hold/, '▶', 'problem', 'Carry on with it'],
  [/^Hold/, '⏸', 'problem', 'Pause it until you release it'],
  [/Flag/, '⚑', 'problem', 'Needs a follow-up: it stays here, marked red, and waits in Issues'],
  [/^Cancel/, '✕', 'problem', 'Stock goes back on sale'],
];
const about = (s: Step) => {
  const a = ABOUT.find(([re]) => re.test(s.label));
  return { icon: a?.[1] ?? '•', kind: (s.danger ? 'problem' : a?.[2] ?? 'order') as Kind, line: s.hint ?? a?.[3] ?? '' };
};
const KIND_TITLE: Record<Kind, string> = { next: 'Other ways', order: 'This order', problem: 'Problems' };

// The row's action: the next step as a button, everything else in a menu that says what each choice does.
export function RowAction({ steps, busy }: { steps: Step[]; busy?: boolean }) {
  const [open, setOpen] = useState<false | 'down' | 'up'>(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  const [main, ...more] = steps;
  if (!main) return null;
  // The next step stands out (filled green); just opening the order, or a step that can't be taken yet, stays plain.
  const strong = !main.disabled && main.label !== 'Open';
  const face = strong ? 'bg-brand-lime text-brand-limeFg hover:brightness-95' : 'bg-slate-100 text-ink hover:bg-slate-200';
  const groups = (['next', 'order', 'problem'] as Kind[]).map((k) => ({ k, steps: more.filter((s) => about(s).kind === k) })).filter((g) => g.steps.length);
  const toggle = () => {
    if (open) { setOpen(false); return; }
    // Near the bottom of the window it opens upward, so it's never cut off.
    const r = box.current?.getBoundingClientRect();
    setOpen(r && window.innerHeight - r.bottom < 340 ? 'up' : 'down');
  };
  return (
    <span ref={box} className="relative inline-flex items-stretch" onClick={(e) => e.stopPropagation()}>
      <button type="button" disabled={main.disabled || busy} title={main.hint ?? about(main).line} onClick={main.run}
        className={clsx('inline-flex h-8 items-center gap-1.5 whitespace-nowrap px-3 text-[13px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-60',
          face, more.length ? 'rounded-l-lg' : 'rounded-lg')}>
        {busy && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />}
        {main.label}
      </button>
      {more.length > 0 && (
        <button type="button" aria-label="More actions" aria-haspopup="menu" aria-expanded={!!open} onClick={toggle} title="More for this order"
          className={clsx('ml-px inline-flex h-8 w-7 items-center justify-center rounded-r-lg transition', face, open && (strong ? 'brightness-90' : 'bg-slate-200'))}>
          <svg viewBox="0 0 20 20" className={clsx('h-4 w-4 transition-transform', open && 'rotate-180')} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m6 8 4 4 4-4" /></svg>
        </button>
      )}
      {open && (
        <span role="menu" className={clsx('absolute right-0 z-30 w-72 overflow-hidden rounded-xl border border-line bg-white py-1.5 text-left shadow-xl',
          open === 'up' ? 'bottom-full mb-1.5' : 'top-full mt-1.5')}>
          {groups.map((g, gi) => (
            <span key={g.k} className={clsx('block', gi > 0 && 'mt-1 border-t border-line pt-1')}>
              <span className="block px-3 pb-0.5 pt-1.5 text-[10px] font-semibold uppercase tracking-wider text-ink-faint">{KIND_TITLE[g.k]}</span>
              {g.steps.map((s) => {
                const a = about(s);
                return (
                  <button key={s.label} type="button" role="menuitem" disabled={s.disabled} onClick={() => { setOpen(false); s.run(); }}
                    className="flex w-full items-start gap-2.5 px-3 py-2 text-left transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40">
                    <span className={clsx('flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs',
                      a.kind === 'problem' ? (s.danger ? 'bg-red-50 text-red-600' : 'bg-orange-50 text-orange-600') : a.kind === 'next' ? 'bg-brand-soft text-brand-dark' : 'bg-slate-100 text-ink-soft')} aria-hidden>{a.icon}</span>
                    <span className="min-w-0">
                      <span className={clsx('block text-[13px] font-medium', s.danger ? 'text-red-600' : 'text-ink')}>{s.label.replace(/^⚑ /, '')}</span>
                      {a.line && <span className="block text-xs leading-snug text-ink-mute">{a.line}</span>}
                    </span>
                  </button>
                );
              })}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

// ---------------------------------------------------------------- holding, with the reason

const HOLD_REASONS = ['Customer asked to wait', 'Payment to confirm', 'Address to confirm', 'Customer not answering', 'Checking stock or quality'];

// Putting one or more orders on hold: why (it becomes the hold note on the order).
export function HoldModal({ orders, onClose, onSave, busy, error }: {
  orders: { display_id: number }[] | null; onClose: () => void; onSave: (reason: string) => void; busy?: boolean; error?: unknown;
}) {
  const [why, setWhy] = useState('');
  useEffect(() => { setWhy(''); }, [orders]);
  const n = orders?.length ?? 0;
  return (
    <Modal open={!!orders} onClose={onClose} title={n === 1 ? `Put #${orders![0].display_id} on hold` : `Put ${n} orders on hold`}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="danger" loading={busy} disabled={!why.trim()} onClick={() => onSave(why.trim())}>⏸ Hold</Button></>}>
      <p className="text-sm text-ink-soft">{n === 1 ? 'It stays' : 'They stay'} in {n === 1 ? 'its' : 'their'} stage, tinted red, with this note, until you release {n === 1 ? 'it' : 'them'}.</p>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {HOLD_REASONS.map((r) => (
          <button key={r} type="button" onClick={() => setWhy(r)}
            className={clsx('rounded-full border px-2.5 py-1 text-xs transition', why === r ? 'border-red-300 bg-red-50 font-medium text-red-700' : 'border-line text-ink-soft hover:bg-slate-50')}>{r}</button>
        ))}
      </div>
      <Textarea className="mt-3 min-h-[72px]" autoFocus placeholder="Why is it on hold? (shows as the hold note)" value={why} onChange={(e) => setWhy(e.target.value)} />
      <div className="mt-2"><ErrorNote error={error} /></div>
    </Modal>
  );
}

// ---------------------------------------------------------------- when they want it delivered

type TimingChoice = '' | Timing;
const TIMINGS: { v: TimingChoice; icon: string; title: string; hint: string }[] = [
  { v: '', icon: '—', title: 'As usual', hint: 'No particular day' },
  { v: 'early', icon: '⚡', title: 'Early delivery', hint: 'As soon as possible, ahead of the rest' },
  { v: 'later', icon: '🕒', title: 'Later', hint: 'Not now; optionally not before a day' },
  { v: 'on_date', icon: '📅', title: 'On a set day', hint: 'Deliver on the day they chose' },
];
export function DeliveryTimingModal({ order, onClose, onSave, busy, error }: {
  order: { display_id: number; delivery_timing?: string | null; delivery_date?: string | null } | null;
  onClose: () => void; onSave: (b: { timing: Timing | null; date: string | null }) => void; busy?: boolean; error?: unknown;
}) {
  const [timing, setTiming] = useState<TimingChoice>('');
  const [date, setDate] = useState('');
  useEffect(() => { setTiming((order?.delivery_timing as TimingChoice) ?? ''); setDate(order?.delivery_date ?? ''); }, [order]);
  const t = todayStr();
  const quick: [string, string][] = [['Tomorrow', addDays(t, 1)], ['In 2 days', addDays(t, 2)], ['In 3 days', addDays(t, 3)], ['In a week', addDays(t, 7)]];
  const needsDate = timing === 'on_date';
  return (
    <Modal open={!!order} onClose={onClose} title={`When to deliver #${order?.display_id ?? ''}`}
      footer={<><Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" loading={busy} disabled={needsDate && !date} onClick={() => onSave({ timing: timing || null, date: timing && timing !== 'early' ? date || null : null })}>Save</Button></>}>
      <div className="grid gap-2 sm:grid-cols-2">
        {TIMINGS.map((x) => (
          <button key={x.v} type="button" aria-pressed={timing === x.v} onClick={() => setTiming(x.v)}
            className={clsx('flex items-start gap-3 rounded-xl border p-3 text-left transition', timing === x.v ? 'border-brand bg-brand-soft ring-2 ring-brand-lime/40' : 'border-line hover:bg-slate-50')}>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-sm text-indigo-700" aria-hidden>{x.icon}</span>
            <span><span className="block text-sm font-medium text-ink">{x.title}</span><span className="block text-xs text-ink-mute">{x.hint}</span></span>
          </button>
        ))}
      </div>
      {(timing === 'later' || timing === 'on_date') && (
        <div className="mt-4 space-y-2 rounded-xl border border-line p-3">
          <span className="block text-xs font-medium text-ink-soft">{timing === 'later' ? 'Not before (optional)' : 'Deliver on'}</span>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="w-44"><Input type="date" min={t} value={date} onChange={(e) => setDate(e.target.value)} /></span>
            {quick.map(([l, d]) => (
              <button key={l} type="button" onClick={() => setDate(d)}
                className={clsx('rounded-full border px-2.5 py-1 text-xs transition', date === d ? 'border-brand bg-brand-soft font-medium text-brand-dark' : 'border-line text-ink-soft hover:bg-slate-50')}>{l}</button>
            ))}
            {date && timing === 'later' && <button type="button" className="text-xs text-ink-mute hover:text-ink" onClick={() => setDate('')}>No day</button>}
          </div>
          {date && <p className="text-xs text-ink-mute">{(() => { const d = dayLabel(date); return timing === 'later' ? `Not before ${d}.` : d === 'today' ? 'Today.' : d === 'tomorrow' ? 'Tomorrow.' : `On ${d}.`; })()}</p>}
        </div>
      )}
      <div className="mt-2"><ErrorNote error={error} /></div>
    </Modal>
  );
}

// ---------------------------------------------------------------- the packing list for the ticked orders
// One group per order: who it's for, then what goes in its parcel (what's left to pack), each with a box to tick.

export type PackOrder = {
  display_id: number; customer_name: string; customer_phone: string; shipping_area: string | null; shipping_district: string; customer_note: string | null;
  items: { title: string; variant_title: string | null; sku: string | null; thumbnail?: string | null; quantity: number }[];
};
// From the list's cards: only what's still to pack.
export const packOrdersOf = (cards: { display_id: number; customer_name: string; customer_phone: string; shipping_area: string | null; shipping_district: string; customer_note: string | null;
  items: { title: string; variant_title: string | null; sku: string | null; thumbnail: string | null; quantity: number; remaining: number }[] }[]): PackOrder[] =>
  [...cards].sort((a, b) => a.display_id - b.display_id).map((o) => ({
    display_id: o.display_id, customer_name: o.customer_name, customer_phone: o.customer_phone, shipping_area: o.shipping_area, shipping_district: o.shipping_district,
    customer_note: o.customer_note, items: o.items.filter((i) => i.remaining > 0).map((i) => ({ title: i.title, variant_title: i.variant_title, sku: i.sku, thumbnail: i.thumbnail, quantity: i.remaining })),
  })).filter((o) => o.items.length);
const unitsOf = (o: PackOrder) => o.items.reduce((n, i) => n + i.quantity, 0);
const where = (o: PackOrder) => [o.shipping_area, o.shipping_district].filter(Boolean).join(', ');

export function packingText(orders: PackOrder[]) {
  const units = orders.reduce((n, o) => n + unitsOf(o), 0);
  return [`Packing list · ${orders.length} order${orders.length === 1 ? '' : 's'} · ${units} unit${units === 1 ? '' : 's'}`,
    ...orders.flatMap((o) => ['', `#${o.display_id} · ${o.customer_name} · ${o.customer_phone} · ${where(o)}`,
      ...o.items.map((i) => `  ☐ ${i.quantity} × ${i.title}${i.variant_title ? ` · ${i.variant_title}` : ''}${i.sku ? ` [${i.sku}]` : ''}`),
      ...(o.customer_note ? [`  Note: ${o.customer_note}`] : [])]),
  ].join('\n');
}

export function PackingListModal({ open, orders, skipped, onClose, onPrint }: {
  open: boolean; orders: PackOrder[]; skipped: number; onClose: () => void; onPrint: () => void;
}) {
  const text = packingText(orders);
  const units = orders.reduce((n, o) => n + unitsOf(o), 0);
  return (
    <Modal open={open} onClose={onClose} wide title={`Packing list · ${orders.length} order${orders.length === 1 ? '' : 's'}`}
      footer={<>
        <span className="mr-auto self-center text-sm text-ink-mute">{units} unit{units === 1 ? '' : 's'} in {orders.length} parcel{orders.length === 1 ? '' : 's'}</span>
        <Button disabled={!orders.length} onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener')}>WhatsApp</Button>
        <Button disabled={!orders.length} onClick={() => { window.location.href = `mailto:?subject=${encodeURIComponent(`Packing list · ${orders.length} orders`)}&body=${encodeURIComponent(text)}`; }}>Email</Button>
        <Button variant="primary" disabled={!orders.length} onClick={onPrint}>Print</Button>
      </>}>
      {skipped > 0 && <p className="mb-3 text-xs text-ink-mute">{skipped} ticked order{skipped === 1 ? ' is' : 's are'} already fully packed and left out.</p>}
      {!orders.length ? <p className="py-6 text-center text-sm text-ink-mute">Nothing left to pack: these orders are already in parcels.</p> : (
        <div className="space-y-3">
          {orders.map((o) => (
            <section key={o.display_id} className="overflow-hidden rounded-xl border border-line">
              <header className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 border-b border-line bg-slate-50 px-3 py-2">
                <span className="text-[15px] font-bold text-ink">#{o.display_id}</span>
                <span className="text-sm font-medium text-ink">{o.customer_name}</span>
                <span className="text-xs tabular-nums text-ink-mute">{o.customer_phone}</span>
                <span className="text-xs text-ink-mute">{where(o)}</span>
                <span className="ml-auto text-xs font-semibold text-ink-soft">{unitsOf(o)} unit{unitsOf(o) === 1 ? '' : 's'}</span>
              </header>
              <ul className="divide-y divide-line">
                {o.items.map((i, k) => (
                  <li key={k} className="flex items-center gap-3 px-3 py-2">
                    <span className="h-4 w-4 shrink-0 rounded border-2 border-slate-300" aria-hidden />
                    {i.thumbnail ? <img src={i.thumbnail} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" /> : <span className="h-9 w-9 shrink-0 rounded-lg bg-slate-100" />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">{i.title}{i.variant_title && <span className="font-normal text-ink-mute"> · {i.variant_title}</span>}</span>
                      {i.sku && <span className="block truncate text-xs text-ink-mute">{i.sku}</span>}
                    </span>
                    <span className="shrink-0 text-base font-semibold tabular-nums">× {i.quantity}</span>
                  </li>
                ))}
              </ul>
              {o.customer_note && <p className="border-t border-line bg-amber-50/60 px-3 py-1.5 text-xs italic text-amber-900">“{o.customer_note}”</p>}
            </section>
          ))}
        </div>
      )}
    </Modal>
  );
}

// The printed packing list (shown only when printing): one block per order, kept whole on a page.
export function PackingListPrint({ orders, store }: { orders: PackOrder[]; store: string }) {
  const units = orders.reduce((n, o) => n + unitsOf(o), 0);
  return (
    <div className="hidden p-8 text-sm print:block">
      <div className="flex justify-between border-b pb-2"><div className="text-lg font-bold">{store}</div>
        <div className="text-right"><div className="font-bold">Packing list · {orders.length} orders · {units} units</div><div>{new Date().toLocaleString('en-GB')}</div></div></div>
      {orders.map((o) => (
        <div key={o.display_id} className="mt-4 break-inside-avoid border-b pb-3">
          <div className="flex flex-wrap gap-x-3"><b className="text-base">#{o.display_id}</b><span className="font-semibold">{o.customer_name}</span><span>{o.customer_phone}</span><span>{where(o)}</span>
            <span className="ml-auto">{unitsOf(o)} units</span></div>
          <table className="mt-1 w-full"><tbody>{o.items.map((i, k) => (
            <tr key={k}><td className="w-6 py-0.5">☐</td><td>{i.title}{i.variant_title ? ` — ${i.variant_title}` : ''}</td><td className="text-ink-mute">{i.sku ?? ''}</td><td className="w-12 text-right font-semibold">× {i.quantity}</td></tr>
          ))}</tbody></table>
          {o.customer_note && <p className="mt-1 italic">Note: {o.customer_note}</p>}
        </div>
      ))}
    </div>
  );
}
