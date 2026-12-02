// The resolve center: a flagged order's issue, or a return or exchange (also opened from the order page or a row's
// menu). Short labels; the details are behind the ⓘ icons.
//   with the courier   not received (didn't receive it / refused, paid nothing or something) · damaged or wrong at the door
//   delivered          damaged or wrong product, item by item: keep (with compensation), return (with its refund),
//                      exchange (the old one comes back, a new one goes out) or resend (a new one goes out, they keep
//                      the old one) · wants to return or exchange
//   close the flag     mark resolved · handled ourselves (delivered, or brought back) · cancel · delete
// What goes out again is a replacement order (packed and booked with a courier on its own); each product's journey is
// followed in Issues → Cases. Goods coming back are received later, their condition asked then.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ContentDialog } from '../../components/ContentDialog.tsx';
import { Info } from '../../components/Info.tsx';
import { ProductPicker } from '../../components/ProductPicker.tsx';
import { Button, ErrorNote, Input, Select, Spinner, clsx } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { label, taka } from '../../lib/format.ts';
import { STAGE_NAME } from './events.ts';
import { ConditionRows } from './ReceiveDialog.tsx';

type Item = { id: string; title: string; variant_title: string | null; thumbnail: string | null; quantity: number; unit_price: number | string; variant_id: string | null;
  product_id: string | null; delivered_quantity: number; shipped_quantity: number; returned_quantity: number };
type Detail = {
  order: { id: string; display_id: number; stage: string; status: string; total: number | string; shipping_total: number | string; customer_phone: string; customer_name: string;
    items: Item[]; parcels: { status: string; courier: string; consignment_id: string | null; items: { order_item_id: string; quantity: number }[] }[];
    flags: { type: string; note: string | null; follow_up_on: string | null; status: string }[];
    returns: { status: string; items: { order_item_id: string; quantity: number }[] }[] };
  money: { outstanding: number; refundable: number }; actions: string[];
};
type Outcome = 'not_received' | 'problem' | 'change' | 'resolved' | 'handled' | 'cancel' | 'delete';
// A product to send (or the one they really got).
type Repl = { variant_id: string | null; title: string; variant_title: string | null; thumbnail: string | null; unit_price: number };
type Action = 'keep' | 'back' | 'exchange' | 'resend';
type LinePlan = { action: Action; qty: number; with: 'same' | 'variant' | 'product'; pick: Repl | null; money: string | null; got: Repl | null };

const TONE = { green: 'bg-[#EAF9D6] text-[#3F7A0A]', red: 'bg-red-50 text-red-600', orange: 'bg-orange-50 text-orange-600', purple: 'bg-purple-50 text-purple-700',
  sky: 'bg-sky-50 text-sky-700', amber: 'bg-amber-50 text-amber-700', slate: 'bg-slate-100 text-slate-600' };
const OPTS: Record<Outcome, { title: string; info: string; icon: string; tone: string }> = {
  not_received: { title: 'Not received', icon: '⤺', tone: TONE.orange, info: 'The customer didn\'t take the parcel: didn\'t receive it (says they never ordered), or refused it at the door, paying nothing or something. It\'s marked coming back; when it arrives you say its condition, and the order is cancelled.' },
  problem: { title: 'Damaged or wrong', icon: '⚠', tone: TONE.red, info: 'Item by item: keep it (with compensation), return it (with its refund), exchange it (the old one comes back, a new one goes out) or resend it (a new one goes out, they keep the old one). What goes out is a replacement order, booked on its own.' },
  change: { title: 'Return or exchange', icon: '⇄', tone: TONE.purple, info: 'They changed their mind: items come back (refunded), or are exchanged for another colour, size or product (they pay any difference and, usually, the delivery).' },
  resolved: { title: 'Mark resolved', icon: '✓', tone: TONE.sky, info: 'The flag is cleared and the order carries on in its stage, marked "Issue solved".' },
  handled: { title: 'Handled ourselves', icon: '✋', tone: TONE.green, info: 'We delivered it ourselves (its cost and the money collected), or it came back to us (the trip\'s cost and its condition; the order is cancelled).' },
  cancel: { title: 'Cancel order', icon: '✕', tone: TONE.amber, info: 'Cancelled and resolved; its stock goes back on sale. Still with the courier, it\'s marked coming back first and cancelled when received.' },
  delete: { title: 'Delete order', icon: '🗑', tone: TONE.slate, info: 'Entered by mistake: it disappears from every list and report.' },
};
const METHODS = [['cash', 'Cash'], ['bkash', 'bKash'], ['nagad', 'Nagad'], ['bank', 'Bank'], ['card', 'Card'], ['other', 'Other']];
const REASONS: Record<string, string[]> = {
  denied: ['Says they never ordered', 'Phone off', 'Not at the address', 'Wrong address'],
  refused: ['Changed their mind', 'Price too high', 'Took too long', 'Didn\'t like it'],
  cancel: ['Customer cancelled', 'Out of stock', 'Duplicate order', 'Fake order'],
  handled: ['Nobody home', 'Our rider delivered it', 'Customer collected it'],
};
const ACTION_NAME: Record<Action, string> = { keep: 'Keep', back: 'Return', exchange: 'Exchange', resend: 'Resend' };

export function ResolveModal({ order, mode = 'resolve', onClose, onDone, canDelete }: {
  order: { id: string; display_id: number } | null; mode?: 'resolve' | 'returns'; onClose: () => void; onDone: (deleted: boolean) => void; canDelete: boolean;
}) {
  if (!order) return null;
  return <ResolveCenter key={`${order.id}:${mode}`} id={order.id} displayId={order.display_id} mode={mode} onClose={onClose} onDone={onDone} canDelete={canDelete} />;
}

function ResolveCenter({ id, displayId, mode, onClose, onDone, canDelete }: {
  id: string; displayId: number; mode: 'resolve' | 'returns'; onClose: () => void; onDone: (deleted: boolean) => void; canDelete: boolean;
}) {
  const qc = useQueryClient();
  const canRefund = useCan()('orders:refund');
  const q = useQuery({ queryKey: ['order', id], queryFn: () => api<Detail>(`/admin/orders/${id}`) });
  const o = q.data?.order;
  const money = q.data?.money ?? { outstanding: 0, refundable: 0 };
  const flags = o?.flags.filter((f) => f.status === 'open') ?? [];
  const live = !!o && o.status !== 'cancelled';
  const delivered = live && o!.parcels.some((p) => p.status === 'delivered');
  // With the courier: a parcel on its way (part of the order may be delivered already).
  const withCourier = live && o!.parcels.some((p) => p.status === 'shipped');
  const comingBack = !!o && o.parcels.some((p) => p.status === 'returning');
  const open = !!o && ['pending', 'confirmed'].includes(o.status);
  const issues: Outcome[] = delivered ? [...(withCourier ? ['not_received' as const] : []), 'problem', 'change'] : withCourier ? ['not_received', 'problem'] : [];
  const closing: Outcome[] = mode === 'resolve' ? (['resolved', 'handled', 'cancel', 'delete'] as Outcome[]).filter((v) =>
    (v !== 'delete' || canDelete) && (v !== 'handled' || (open && !delivered && !comingBack)) && (v !== 'cancel' || (live && !delivered && !comingBack && o!.status !== 'completed'))) : [];

  const [outcome, setOutcome] = useState<Outcome | null>(null);
  useEffect(() => {
    if (!o || outcome) return;
    const types = flags.map((f) => f.type);
    const pick: Outcome | undefined = mode === 'returns' ? issues[0]
      : types.includes('wrong_item') && (delivered || withCourier) ? 'problem'
        : types.includes('customer_return') ? (delivered ? 'change' : withCourier ? 'not_received' : undefined)
          : types.includes('courier_issue') && withCourier ? 'not_received' : undefined;
    setOutcome(pick ?? (closing.includes('resolved') ? 'resolved' : issues[0] ?? closing[0] ?? null));
  }, [o]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- form state
  const [note, setNote] = useState('');
  const [nr, setNr] = useState<'denied' | 'refused' | 'paid'>('denied');
  const [doorAmount, setDoorAmount] = useState(''); const [doorMethod, setDoorMethod] = useState('cod');
  const [block, setBlock] = useState(false); const [keepAdvance, setKeepAdvance] = useState(true);
  const [problem, setProblem] = useState<'damaged' | 'wrong_item'>('damaged');
  const [plan, setPlan] = useState<Record<string, LinePlan>>({});
  const [received, setReceived] = useState(false); const [damaged, setDamaged] = useState<Record<string, number>>({});
  const [free, setFree] = useState(true); const [replDelivery, setReplDelivery] = useState('0');
  const [backMethod, setBackMethod] = useState('bkash'); const [backWhen, setBackWhen] = useState<'on_receipt' | 'now'>('on_receipt');
  const [tripPays, setTripPays] = useState<'us' | 'them'>('us'); const [tripAmt, setTripAmt] = useState(''); const [tripCost, setTripCost] = useState('');
  const [collected, setCollected] = useState<string | null>(null); const [doorPays, setDoorPays] = useState<'paid' | 'nothing'>('paid');
  const [how, setHow] = useState<'delivered' | 'returned'>('delivered');
  const [cost, setCost] = useState(''); const [paid, setPaid] = useState(''); const [method, setMethod] = useState('cash');

  const items = o?.items ?? [];
  const handledHow = withCourier ? how : 'delivered';
  const atDoor = withCourier && !delivered && outcome === 'problem';
  const pending = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of o?.returns ?? []) if (r.status === 'requested') for (const l of r.items) m.set(l.order_item_id, (m.get(l.order_item_id) ?? 0) + l.quantity);
    return m;
  }, [o]);
  const maxOf = (i: Item) => Math.max(0, (atDoor ? i.shipped_quantity : i.delivered_quantity) - i.returned_quantity - (pending.get(i.id) ?? 0));
  const lines = items.filter((i) => maxOf(i) > 0);
  const actionsFor: Action[] = atDoor ? ['keep', 'back', 'exchange'] : outcome === 'problem' ? ['keep', 'back', 'exchange', 'resend'] : ['keep', 'back', 'exchange'];

  // Fresh defaults for each situation.
  useEffect(() => {
    if (!o || !outcome) return;
    const one = lines.length === 1;
    const first: Action = atDoor ? 'back' : outcome === 'problem' ? 'exchange' : 'back';
    setPlan(Object.fromEntries(lines.map((i) => [i.id, { action: one ? first : 'keep', qty: maxOf(i), with: 'same' as const, pick: null, money: null, got: null }])));
    setReceived(false); setDamaged({});
    setFree(outcome === 'problem' && !atDoor);
    setReplDelivery(outcome === 'change' ? String(Number(o.shipping_total)) : '0');
    setBackWhen('on_receipt'); setTripPays('us'); setTripAmt(''); setTripCost('');
    setCollected(null); setDoorPays('paid');
    if (outcome === 'handled') setPaid(String(Number(money.outstanding) || ''));
  }, [outcome, o?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the plan, line by line
  const price = (i: Item) => Number(i.unit_price);
  const rows = lines.map((i) => ({ i, p: plan[i.id] })).filter((x) => x.p && actionsFor.includes(x.p.action));
  const of = (a: Action) => rows.filter((x) => x.p.action === a);
  const backs = of('back'), swaps = of('exchange'), resends = of('resend'), keeps = of('keep');
  const newOf = (x: { i: Item; p: LinePlan }): Repl | null => x.p.with === 'same'
    ? { variant_id: x.i.variant_id, title: x.i.title, variant_title: x.i.variant_title, thumbnail: x.i.thumbnail, unit_price: price(x.i) } : x.p.pick;
  const wrong = outcome === 'problem' && problem === 'wrong_item';
  const sentOf = (i: Item) => (wrong ? plan[i.id]?.got?.variant_id ?? null : null);
  const comesBack = [...backs, ...swaps].map((x) => ({ order_item_id: x.i.id, quantity: x.p.qty, ...(sentOf(x.i) ? { sent_variant_id: sentOf(x.i) } : {}) }));
  const keptWrong = wrong ? lines.filter((i) => sentOf(i)).map((i) => ({ order_item_id: i.id, sent_variant_id: sentOf(i)!,
    quantity: maxOf(i) - (comesBack.find((l) => l.order_item_id === i.id)?.quantity ?? 0) })).filter((l) => l.quantity > 0) : [];
  const units = comesBack.reduce((s, l) => s + l.quantity, 0);
  const replLines = [...swaps, ...resends].map((x) => {
    const n2 = newOf(x);
    // Not free: an exchange pays the difference (the old one was paid for); a resend, or anything at the door (never
    // paid), the full price.
    return n2 ? { ...n2, quantity: x.p.qty, replaces_item_id: x.i.id, unit: free ? 0 : atDoor || x.p.action === 'resend' ? n2.unit_price : Math.max(0, n2.unit_price - price(x.i)) } : null;
  });
  const replMissing = replLines.some((r) => !r);
  const replTotal = replLines.reduce((s, r) => s + (r ? r.unit * r.quantity : 0), 0) + (Number(replDelivery) || 0);
  // Money per line: a return's refund (its price), an exchange for less (the difference), what they keep (compensation).
  const moneyDefault = (x: { i: Item; p: LinePlan }) => x.p.action === 'back' ? price(x.i) * x.p.qty
    : x.p.action === 'exchange' && !atDoor && !free ? (() => { const n2 = newOf(x); return n2 ? Math.max(0, price(x.i) - n2.unit_price) * x.p.qty : 0; })() : 0;
  const moneyOf = (x: { i: Item; p: LinePlan }) => (x.p.money !== null ? Number(x.p.money) || 0 : moneyDefault(x));
  const refundTotal = atDoor ? 0 : [...backs, ...swaps].reduce((s, x) => s + moneyOf(x), 0);
  const compTotal = atDoor || outcome !== 'problem' ? 0 : keeps.reduce((s, x) => s + moneyOf(x), 0);
  const giving = refundTotal + compTotal;
  // At the door: they pay for what they keep (and the delivery); the rest of the order is let go.
  const handedBack = items.reduce((s, i) => s + price(i) * (plan[i.id] && plan[i.id].action !== 'keep' ? plan[i.id].qty : 0), 0);
  const doorDefault = Math.min(money.outstanding, Math.max(0, Number(o?.total ?? 0) - handedBack - money.refundable));
  const doorCollected = doorPays === 'nothing' ? 0 : Number(collected ?? doorDefault) || 0;
  const waive = atDoor ? Math.max(0, money.outstanding - doorCollected) : 0;
  const backNow = !units || received || backWhen === 'now';
  const condLines = comesBack.map((l) => { const i = items.find((x) => x.id === l.order_item_id)!; return { key: l.order_item_id, title: i.title, variant_title: i.variant_title, thumbnail: i.thumbnail, quantity: l.quantity }; });
  const damagedLines = (keys: { key: string }[]) => keys.map((l) => ({ order_item_id: l.key, quantity: damaged[l.key] ?? 0 })).filter((l) => l.quantity > 0);
  const outLines = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of o?.parcels ?? []) if (p.status === 'shipped') for (const l of p.items) m.set(l.order_item_id, (m.get(l.order_item_id) ?? 0) + l.quantity);
    return [...m].map(([key, quantity]) => { const i = items.find((x) => x.id === key); return { key, title: i?.title ?? 'Item', variant_title: i?.variant_title ?? null, thumbnail: i?.thumbnail ?? null, quantity }; });
  }, [o]); // eslint-disable-line react-hooks/exhaustive-deps
  const bookedLeft = o?.parcels.filter((p) => p.status === 'packed' && p.consignment_id) ?? [];

  const planned2 = outcome === 'problem' || outcome === 'change';
  const ready = !!outcome && (
    outcome === 'not_received' ? nr !== 'paid' || Number(doorAmount) > 0
      : outcome === 'handled' ? cost !== ''
        : planned2 ? (atDoor ? units > 0 || doorCollected > 0 : units > 0 || replLines.length > 0 || giving > 0 || keptWrong.length > 0)
          && !replMissing && (giving <= 0 || canRefund) && giving <= money.refundable + money.outstanding
          : true);

  const body = () => {
    const n = note.trim() || null;
    switch (outcome) {
      case 'not_received': return { outcome: 'send_back', reason: nr === 'denied' ? 'denied' : 'refused', note: n, block: nr === 'denied' && block, keep_advance: keepAdvance,
        paid: nr === 'paid' && Number(doorAmount) > 0 ? { amount: Number(doorAmount), method: doorMethod } : null };
      case 'problem': case 'change': return {
        outcome: 'take_back', kind: outcome === 'problem' ? problem : swaps.length && !backs.length ? 'exchange' : 'unwanted', note: n, items: comesBack, kept_wrong: keptWrong.length ? keptWrong : undefined,
        write_off: outcome === 'problem' && problem === 'damaged', received: !atDoor && units > 0 && received, damaged: received ? damagedLines(condLines) : undefined,
        customer_pays: !atDoor && tripPays === 'them' ? Number(tripAmt) || 0 : undefined, return_cost: tripCost ? Number(tripCost) : undefined,
        at_door: atDoor ? { collected: doorCollected } : null, waive: waive || undefined,
        replacement: replLines.length ? { free: false, delivery_charge: Number(replDelivery) || 0,
          items: replLines.map((r) => ({ variant_id: r!.variant_id, quantity: r!.quantity, unit_price: r!.unit, replaces_item_id: r!.replaces_item_id, ...(r!.variant_id ? {} : { title: r!.title }) })) } : null,
        refund: refundTotal > 0 ? { amount: refundTotal, method: backMethod, when: backNow ? 'now' : 'on_receipt' } : null,
        compensation: compTotal > 0 ? { amount: compTotal, method: backMethod } : null,
      };
      case 'handled': return { outcome: 'handled', how: handledHow, note: n, cost: Number(cost) || 0,
        payment: handledHow === 'delivered' && Number(paid) > 0 ? { amount: Number(paid), method } : null, damaged: handledHow === 'returned' ? damagedLines(outLines) : undefined };
      case 'resolved': return { outcome: 'return', note: n };
      default: return { outcome, note: n };
    }
  };
  const save = useMutation({
    mutationFn: () => post(`/admin/orders/${id}/resolve`, body()),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['order', id] }); qc.invalidateQueries({ queryKey: ['orders'] }); qc.invalidateQueries({ queryKey: ['processing'] }); onDone(outcome === 'delete'); },
  });
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !save.isPending) onClose(); };
    window.addEventListener('keydown', k); document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = ''; };
  }, [onClose, save.isPending]);

  // ---- what will happen (behind the ⓘ by the button)
  const what: string[] = [];
  const u = (x: number) => `${x} unit${x === 1 ? '' : 's'}`;
  if (outcome === 'not_received') {
    what.push('Marked coming back (Issues → Coming back). When it arrives you say its condition; then the order is cancelled.');
    what.push(nr === 'paid' && Number(doorAmount) > 0 ? `${taka(Number(doorAmount))} paid at the door is kept.` : 'The courier\'s charge is the loss.');
    if (money.refundable > 0) what.push(keepAdvance ? `The ${taka(money.refundable)} paid up front is kept.` : `The ${taka(money.refundable)} paid up front shows as a refund to make.`);
  }
  if (planned2) {
    if (atDoor) what.push(`Counts as delivered: the courier collects ${taka(doorCollected)}${waive > 0 ? `; the other ${taka(waive)} is let go` : ''}.`);
    if (wrong && (comesBack.some((l) => l.sent_variant_id) || keptWrong.length)) what.push('Stock is put right: what they got leaves the shelf, what they ordered goes back.');
    if (units && !atDoor) what.push(received ? `${u(units)} already back: damaged ones written off, the rest on the shelf.` : `${u(units)} coming back (Issues → Coming back); you say their condition when they arrive.`);
    if (replLines.length) what.push(`A replacement order (${u(replLines.reduce((s, r) => s + (r?.quantity ?? 0), 0))}) goes to To pack, ${replTotal > 0 ? `${taka(replTotal)} to pay` : 'free'}, linked to #${displayId}.`);
    if (refundTotal > 0) what.push(`${taka(refundTotal)} back ${backNow ? 'now' : 'when it\'s back'}: the bill goes down by it; what they paid above it is refunded.`);
    if (compTotal > 0) what.push(`${taka(compTotal)} compensation now, for what they keep.`);
  }
  if (outcome === 'resolved') what.push(`It carries on from ${o ? STAGE_NAME[o.stage] ?? label(o.stage) : 'its stage'}, marked ✓ Issue solved.`);
  if (outcome === 'handled') what.push(handledHow === 'delivered' ? 'Delivered, the money recorded, its cost entered, settled.' : 'Back on the shelf (damaged ones written off), cancelled, the trip\'s cost entered.');
  if (outcome === 'cancel') what.push(withCourier ? 'With the courier: marked coming back, cancelled when received.' : 'Cancelled; its stock goes back on sale; anything paid shows as a refund to make.');
  if (outcome === 'delete') what.push('Gone from every list and report. This can\'t be undone.');
  if ((outcome === 'cancel' || outcome === 'delete' || outcome === 'handled') && bookedLeft.length) for (const p of bookedLeft) what.push(`Booked with ${label(p.courier)} (${p.consignment_id}): cancel it in their panel too.`);
  if (flags.length && outcome && outcome !== 'delete') what.push('The flag is resolved with a note.');

  const submit = outcome === 'not_received' ? 'Mark as coming back'
    : planned2 ? (atDoor ? 'Done at the door' : units ? (replLines.length ? 'Start return & exchange' : 'Start the return') : replLines.length ? 'Send replacement' : 'Give money back')
      : outcome === 'resolved' ? 'Mark resolved' : outcome === 'handled' ? (handledHow === 'delivered' ? 'Mark delivered' : 'Mark brought back')
        : outcome === 'cancel' ? (withCourier ? 'Mark as coming back' : 'Cancel order') : outcome === 'delete' ? 'Delete order' : 'Choose';
  const reasons = outcome === 'not_received' ? REASONS[nr === 'denied' ? 'denied' : 'refused'] : outcome === 'cancel' ? REASONS.cancel : outcome === 'handled' ? REASONS.handled : [];
  const bookedWarn = (outcome === 'cancel' || outcome === 'delete' || outcome === 'handled') && bookedLeft.length > 0;

  const optButton = (v: Outcome) => (
    <button key={v} type="button" aria-pressed={outcome === v} onClick={() => setOutcome(v)} title={OPTS[v].info}
      className={clsx('flex w-full items-center gap-2.5 rounded-lg border px-2.5 py-2 text-left transition',
        outcome === v ? 'border-brand bg-white shadow-sm ring-2 ring-brand-lime/40' : 'border-transparent hover:border-line hover:bg-white')}>
      <span className={clsx('flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-[13px]', OPTS[v].tone)} aria-hidden>{OPTS[v].icon}</span>
      <span className="text-[13px] font-semibold text-ink">{OPTS[v].title}</span>
    </button>
  );

  return (
    <ContentDialog label={`Resolve order #${displayId}`} onClose={() => !save.isPending && onClose()} maxWidth={940}
      className="h-[min(100%,660px)] [&_input:not([type=checkbox]):not([type=radio])]:!py-1.5 [&_select]:!py-1.5">
        <header className="flex shrink-0 items-center gap-2.5 bg-[#151517] px-4 py-2.5 text-white">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-red-500/15 text-sm text-red-300" aria-hidden>⚑</span>
          <div className="min-w-0">
            <h2 className="text-[15px] font-bold leading-tight tracking-tight">{mode === 'returns' ? 'Return or exchange' : 'Resolve'} · #{displayId}</h2>
            <p className="truncate text-xs text-zinc-400">{o ? `${o.customer_name} · ${STAGE_NAME[o.stage] ?? label(o.stage)} · ${taka(Number(o.total))}${money.outstanding ? ` · owes ${taka(money.outstanding)}` : ' · paid'}` : 'Loading…'}</p>
          </div>
          <button onClick={onClose} className="ml-auto rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white" aria-label="Close">✕</button>
        </header>
        {flags.length > 0 && <div className="shrink-0 truncate border-b border-red-100 bg-red-50 px-4 py-1.5 text-[13px] text-red-800">
          {flags.map((f) => `⚑ ${label(f.type)}${f.note ? `: ${f.note}` : ''}`).join('   ·   ')}</div>}
        {!o ? <div className="p-10">{q.error ? <ErrorNote error={q.error} /> : <Spinner />}</div> : (
          <div className="grid min-h-0 flex-1 md:grid-cols-[13.5rem_1fr]">
            <nav className="min-h-0 space-y-4 overflow-y-auto border-r border-line bg-[#F3F2ED] p-2.5">
              <section>
                <Hd>{withCourier && delivered ? 'Part delivered' : withCourier ? 'With the courier' : delivered ? 'Delivered' : 'The goods'}</Hd>
                {issues.length ? <div className="space-y-1">{issues.map(optButton)}</div>
                  : <p className="px-2 text-xs text-ink-mute">{comingBack ? 'On its way back: receive it when it arrives.' : 'Opens once it\'s with the courier or delivered.'}</p>}
              </section>
              {closing.length > 0 && <section><Hd>Close the flag</Hd><div className="space-y-1">{closing.map(optButton)}</div></section>}
            </nav>

            <div className="flex min-h-0 flex-col">
              <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
                {outcome && <div className="flex items-center gap-2">
                  <span className={clsx('flex h-7 w-7 items-center justify-center rounded-lg text-sm', OPTS[outcome].tone)} aria-hidden>{OPTS[outcome].icon}</span>
                  <h3 className="text-base font-bold tracking-tight">{OPTS[outcome].title}</h3><Info wide side="bottom">{OPTS[outcome].info}</Info>
                </div>}

                {outcome === 'not_received' && (
                  <Box>
                    <Seg value={nr} onChange={(v) => setNr(v as typeof nr)} options={[['denied', 'Didn\'t receive'], ['refused', 'Refused, paid nothing'], ['paid', 'Refused, paid some']]} />
                    {nr === 'paid' && <Row label="They paid">
                      <span className="w-28"><Input type="number" min={0} placeholder="৳" value={doorAmount} onChange={(e) => setDoorAmount(e.target.value)} autoFocus /></span>
                      <span className="w-44"><Select value={doorMethod} onChange={(e) => setDoorMethod(e.target.value)}><option value="cod">To the courier</option>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></span>
                    </Row>}
                    {money.refundable > 0 && <Row label={<>Advance {taka(money.refundable)} <Info>Paid up front (usually the delivery charge). Kept, it covers the trip; given back, it shows as a refund to make.</Info></>}>
                      <Seg small value={keepAdvance ? 'keep' : 'refund'} onChange={(v) => setKeepAdvance(v === 'keep')} options={[['keep', 'Keep'], ['refund', 'Give back']]} /></Row>}
                    {nr === 'denied' && <Check on={block} set={setBlock}>Block this number <Info>{o.customer_phone} can no longer order on the website.</Info></Check>}
                  </Box>
                )}

                {outcome === 'problem' && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Seg value={problem} onChange={(v) => setProblem(v as typeof problem)} options={[['damaged', 'Damaged'], ['wrong_item', 'Wrong product']]} />
                    <Info wide>{problem === 'wrong_item' ? 'Say what they got (on each item) and stock is put right: what they got leaves the shelf, what they ordered goes back on it.' : 'What comes back damaged is written off when you receive it.'}</Info>
                    {atDoor && <span className="text-xs text-ink-mute">At the door <Info wide>The courier is there: they keep and pay for some items, hand back or exchange the others.</Info></span>}
                  </div>
                )}

                {planned2 && (
                  <Box title={<>Each item <Info wide>Keep: they keep it{outcome === 'problem' && !atDoor ? ' (compensation optional)' : ''}. Return: it comes back{atDoor ? '' : ' (refund)'}. Exchange: it comes back and a new one goes out.{actionsFor.includes('resend') ? ' Resend: a new one goes out, they keep the old one.' : ''}</Info></>}>
                    {!lines.length ? <p className="text-sm text-ink-mute">Everything is already back or on its way back.</p> : (
                      <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-white">
                        {lines.map((i) => plan[i.id] && <PlanRow key={i.id} item={i} max={maxOf(i)} plan={plan[i.id]} set={(p) => setPlan({ ...plan, [i.id]: p })} actions={actionsFor}
                          moneyLabel={atDoor ? null : plan[i.id].action === 'back' ? 'Refund' : plan[i.id].action === 'keep' && outcome === 'problem' ? 'Compensation' : plan[i.id].action === 'exchange' && !free ? 'Difference back' : null}
                          moneyDefault={moneyDefault({ i, p: plan[i.id] })} wrong={wrong} />)}
                      </div>
                    )}
                  </Box>
                )}

                {planned2 && replLines.length > 0 && (
                  <Box title={<>Replacement order <Info>Goes to To pack and is booked with a courier on its own, linked to #{displayId}. Follow it in Issues → Cases.</Info></>}>
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px]">
                      <Check on={free} set={setFree}>Free</Check>
                      <label className="flex items-center gap-2 text-ink-soft">Delivery ৳<span className="w-20"><Input type="number" min={0} value={replDelivery} onChange={(e) => setReplDelivery(e.target.value)} /></span></label>
                      <span className="ml-auto text-ink-soft">{replTotal > 0 ? <>They pay <b className="text-ink">{taka(replTotal)}</b></> : <b className="text-[#2F5B06]">Free</b>}</span>
                    </div>
                  </Box>
                )}

                {atDoor && (
                  <Box title="Paid at the door">
                    <div className="flex flex-wrap items-center gap-2">
                      <Seg small value={doorPays} onChange={(v) => setDoorPays(v as typeof doorPays)} options={[['paid', 'They paid'], ['nothing', 'Nothing']]} />
                      {doorPays === 'paid' && <span className="w-28"><Input type="number" min={0} value={collected ?? String(doorDefault)} onChange={(e) => setCollected(e.target.value)} /></span>}
                      <Info>For what they keep and the delivery{money.refundable > 0 ? `, less ${taka(money.refundable)} already paid` : ''}. The rest of the order is let go.</Info>
                    </div>
                  </Box>
                )}

                {planned2 && !atDoor && (units > 0 || giving > 0) && (
                  <Box title="Money and the trip back">
                    {giving > 0 && <Row label={<>Back to them <b className="text-ink">{taka(giving)}</b></>}>
                      <span className="w-28"><Select value={backMethod} onChange={(e) => setBackMethod(e.target.value)}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></span>
                      {units > 0 && refundTotal > 0 && !received && <Seg small value={backWhen} onChange={(v) => setBackWhen(v as typeof backWhen)} options={[['on_receipt', "When it's back"], ['now', 'Now']]} />}
                      <Info>The bill goes down by it; what they've paid above the new bill is refunded{money.outstanding ? ` (they still owe ${taka(money.outstanding)})` : ''}.{compTotal > 0 ? ' Compensation goes now.' : ''}</Info>
                    </Row>}
                    {!canRefund && giving > 0 && <p className="text-xs text-amber-700">Needs the refund permission.</p>}
                    {units > 0 && <Row label="Trip back">
                      <Seg small value={tripPays} onChange={(v) => setTripPays(v as typeof tripPays)} options={[['us', 'We pay'], ['them', 'They pay']]} />
                      {tripPays === 'them' && <span className="w-24"><Input type="number" min={0} placeholder="They pay ৳" value={tripAmt} onChange={(e) => setTripAmt(e.target.value)} /></span>}
                      <span className="w-28"><Input type="number" min={0} placeholder="Costs us ৳" value={tripCost} onChange={(e) => setTripCost(e.target.value)} /></span>
                    </Row>}
                    {units > 0 && <Check on={received} set={setReceived}>Already back with us</Check>}
                    {units > 0 && received && <ConditionRows lines={condLines} damaged={damaged} set={setDamaged} />}
                  </Box>
                )}

                {outcome === 'handled' && (
                  <Box>
                    {withCourier && <Seg value={handledHow} onChange={(v) => setHow(v as typeof how)} options={[['delivered', 'We delivered it'], ['returned', 'It came back to us']]} />}
                    <Row label={handledHow === 'delivered' ? 'Delivery cost' : 'Trip cost'}><span className="w-28"><Input type="number" min={0} value={cost} onChange={(e) => setCost(e.target.value)} placeholder="৳" autoFocus /></span></Row>
                    {handledHow === 'delivered' && <Row label="Collected">
                      <span className="w-28"><Input type="number" min={0} value={paid} onChange={(e) => setPaid(e.target.value)} /></span>
                      <span className="w-28"><Select value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></span>
                    </Row>}
                    {handledHow === 'returned' && <ConditionRows lines={outLines} damaged={damaged} set={setDamaged} />}
                  </Box>
                )}

                {bookedWarn && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">Booked with {bookedLeft.map((p) => `${label(p.courier)} ${p.consignment_id}`).join(', ')}: cancel it in their panel too.</p>}

                {outcome && outcome !== 'delete' && (
                  <div className="space-y-1.5">
                    {reasons.length > 0 && <div className="flex flex-wrap gap-1.5">{reasons.map((r) => (
                      <button key={r} type="button" onClick={() => setNote(r)} className={clsx('rounded-full border px-2.5 py-0.5 text-xs transition', note === r ? 'border-brand bg-brand-lime font-semibold text-brand-limeFg' : 'border-line bg-white text-ink-soft hover:border-slate-300')}>{r}</button>
                    ))}</div>}
                    <Input placeholder={outcome === 'not_received' || outcome === 'cancel' ? 'Reason (optional)' : 'Note (optional)'} value={note} onChange={(e) => setNote(e.target.value)} />
                  </div>
                )}
                <ErrorNote error={save.error} />
              </div>
              <footer className="flex shrink-0 items-center gap-2 border-t border-line bg-white px-4 py-2.5">
                {what.length > 0 && <span className="mr-auto flex items-center gap-1 text-xs text-ink-mute">What happens <Info wide>{what.map((w, k) => <span key={k} className="block">• {w}</span>)}</Info></span>}
                <Button onClick={onClose}>Cancel</Button>
                <Button variant={outcome === 'delete' || outcome === 'cancel' ? 'danger' : 'primary'} loading={save.isPending} disabled={!ready}
                  onClick={() => (outcome !== 'delete' || confirm(`Delete order #${displayId}? This can't be undone.`)) && save.mutate()}>{submit}</Button>
              </footer>
            </div>
          </div>
        )}
    </ContentDialog>
  );
}

// One item's plan: keep, return, exchange or resend (how many, for what, and its money); a wrong product: what they got.
function PlanRow({ item: i, max, plan, set, actions, moneyLabel, moneyDefault, wrong }: {
  item: Item; max: number; plan: LinePlan; set: (p: LinePlan) => void; actions: Action[]; moneyLabel: string | null; moneyDefault: number; wrong: boolean;
}) {
  const [asking, setAsking] = useState(false);
  const goesOut = plan.action === 'exchange' || plan.action === 'resend';
  return (
    <div className={clsx('space-y-2 px-2.5 py-2', plan.action !== 'keep' && 'bg-brand-soft/30')}>
      <div className="flex flex-wrap items-center gap-2.5">
        {i.thumbnail ? <img src={i.thumbnail} alt="" className="h-9 w-9 shrink-0 rounded-lg object-cover" /> : <span className="h-9 w-9 shrink-0 rounded-lg bg-slate-100" />}
        <span className="min-w-[8rem] flex-1">
          <span className="block truncate text-sm font-medium text-ink" title={i.title}>{i.title}{i.variant_title && <span className="font-normal text-ink-mute"> · {i.variant_title}</span>}</span>
          <span className="block text-xs text-ink-mute">{taka(Number(i.unit_price))} · {max} unit{max === 1 ? '' : 's'}</span>
        </span>
        <Seg small value={plan.action} onChange={(v) => set({ ...plan, action: v as Action, money: null })} options={actions.map((a) => [a, ACTION_NAME[a]])} />
        {plan.action !== 'keep' && max > 1 && (
          <label className="flex items-center gap-1 text-xs text-ink-mute">
            <span className="w-14"><Input type="number" min={1} max={max} value={plan.qty} aria-label="How many" onChange={(e) => set({ ...plan, qty: Math.max(1, Math.min(max, Number(e.target.value))), money: null })} /></span>/{max}
          </label>
        )}
      </div>
      {(moneyLabel || goesOut || wrong) && (
        <div className="ml-[2.875rem] flex flex-wrap items-center gap-x-3 gap-y-1.5">
          {moneyLabel && <label className="flex items-center gap-1.5 text-xs text-ink-soft">{moneyLabel} ৳
            <span className="w-24"><Input type="number" min={0} value={plan.money ?? String(moneyDefault || '')} placeholder="0" onChange={(e) => set({ ...plan, money: e.target.value })} /></span></label>}
          {goesOut && <>
            <Seg small value={plan.with} onChange={(v) => set({ ...plan, with: v as LinePlan['with'], pick: null, money: null })}
              options={[['same', 'Same'], ['variant', 'Colour / size'], ['product', 'Other product']]} />
            {plan.action === 'resend' && <span className="text-[11px] text-ink-mute">they keep the old one</span>}
          </>}
          {wrong && (plan.got ? <span className="flex items-center gap-1 text-xs text-ink-soft">Got: <Chosen r={plan.got} onClear={() => set({ ...plan, got: null })} /></span>
            : <button type="button" onClick={() => setAsking(!asking)} className="text-xs font-medium text-brand hover:underline">{asking ? 'Close' : 'What did they get?'}</button>)}
        </div>
      )}
      {goesOut && plan.with === 'variant' && <div className="ml-[2.875rem]">{i.product_id ? <VariantPick productId={i.product_id} not={i.variant_id} value={plan.pick} onPick={(r) => set({ ...plan, pick: r, money: null })} />
        : <p className="text-xs text-ink-mute">A custom item has no colours or sizes: choose another product.</p>}</div>}
      {goesOut && plan.with === 'product' && <div className="ml-[2.875rem]">{plan.pick ? <Chosen r={plan.pick} onClear={() => set({ ...plan, pick: null })} />
        : <ProductPicker placeholder="Search the product to send…" onPick={(v) => set({ ...plan, pick: { variant_id: v.variant_id, title: v.title, variant_title: v.variant_title, thumbnail: v.thumbnail, unit_price: v.price }, money: null })} />}</div>}
      {wrong && asking && !plan.got && (
        <div className="ml-[2.875rem] space-y-1.5">
          {i.product_id && <VariantPick productId={i.product_id} not={i.variant_id} value={null} anyStock onPick={(r) => { set({ ...plan, got: r }); setAsking(false); }} />}
          <ProductPicker placeholder="…or search the product they got" onPick={(v) => { set({ ...plan, got: { variant_id: v.variant_id, title: v.title, variant_title: v.variant_title, thumbnail: v.thumbnail, unit_price: v.price } }); setAsking(false); }} />
        </div>
      )}
    </div>
  );
}

// The same product's other colours and sizes.
function VariantPick({ productId, not, value, onPick, anyStock }: { productId: string; not: string | null; value: Repl | null; onPick: (r: Repl) => void; anyStock?: boolean }) {
  const p = useQuery({ queryKey: ['product', productId], queryFn: () => api<{ product: { title: string; thumbnail: string | null; variants: { id: string; title: string; price: number; available: number | null; image_url: string | null }[] } }>(`/admin/products/${productId}`) });
  const vs = (p.data?.product.variants ?? []).filter((v) => v.id !== not);
  if (p.isLoading) return <p className="text-xs text-ink-mute">Loading its colours and sizes…</p>;
  if (!vs.length) return <p className="text-xs text-ink-mute">This product has no other colour or size: choose another product.</p>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {vs.map((v) => {
        const on = value?.variant_id === v.id;
        return (
          <button key={v.id} type="button" aria-pressed={on} disabled={!anyStock && v.available !== null && v.available <= 0}
            onClick={() => onPick({ variant_id: v.id, title: p.data!.product.title, variant_title: v.title === 'Default' ? null : v.title, thumbnail: v.image_url ?? p.data!.product.thumbnail, unit_price: Number(v.price) })}
            className={clsx('rounded-lg border px-2.5 py-1.5 text-left text-xs transition disabled:cursor-not-allowed disabled:opacity-40',
              on ? 'border-brand bg-brand-lime font-semibold text-brand-limeFg' : 'border-line bg-white text-ink-soft hover:border-slate-300')}>
            {v.title}<span className="ml-1.5 tabular-nums opacity-70">{taka(Number(v.price))}{v.available !== null ? ` · ${v.available} left` : ''}</span>
          </button>
        );
      })}
    </div>
  );
}

const Chosen = ({ r, onClear }: { r: Repl; onClear: () => void }) => (
  <span className="inline-flex items-center gap-2 rounded-lg border border-brand bg-white py-1 pl-1 pr-2 text-sm">
    {r.thumbnail ? <img src={r.thumbnail} alt="" className="h-7 w-7 rounded-md object-cover" /> : <span className="h-7 w-7 rounded-md bg-slate-100" />}
    {r.title}{r.variant_title && <span className="text-ink-mute">· {r.variant_title}</span>}<span className="tabular-nums text-ink-mute">{taka(r.unit_price)}</span>
    <button type="button" className="text-ink-mute hover:text-red-600" aria-label="Choose another" onClick={onClear}>✕</button>
  </span>
);

const Hd = ({ children }: { children: ReactNode }) => <h4 className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-wider text-ink-mute">{children}</h4>;
const Box = ({ title, children }: { title?: ReactNode; children: ReactNode }) => (
  <section className="space-y-2.5 rounded-xl border border-line bg-white p-3">{title && <h4 className="flex items-center gap-1 text-[13px] font-semibold text-ink">{title}</h4>}{children}</section>
);
const Row = ({ label: l, children }: { label: ReactNode; children: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5"><span className="flex w-36 shrink-0 items-center gap-1 text-[13px] text-ink-soft">{l}</span>{children}</div>
);
function Check({ on, set, children }: { on: boolean; set: (v: boolean) => void; children: ReactNode }) {
  return <label className="flex cursor-pointer items-center gap-2 text-[13px] text-ink-soft"><input type="checkbox" className="h-4 w-4 accent-brand" checked={on} onChange={(e) => set(e.target.checked)} /><span className="flex items-center gap-1">{children}</span></label>;
}
function Seg({ value, onChange, options, small }: { value: string; onChange: (v: string) => void; options: [string, string][]; small?: boolean }) {
  return (
    <div role="group" className="inline-flex flex-wrap gap-0.5 rounded-lg border border-line bg-white p-0.5">
      {options.map(([v, l]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}
          className={clsx('rounded-md transition', small ? 'px-2.5 py-1 text-xs' : 'px-2.5 py-1 text-[13px]',
            value === v ? 'bg-brand-lime font-semibold text-brand-limeFg shadow-sm' : 'text-ink-soft hover:bg-slate-100 hover:text-ink')}>{l}</button>
      ))}
    </div>
  );
}
