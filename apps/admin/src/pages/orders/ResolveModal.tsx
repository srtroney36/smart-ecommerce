// The resolve center: resolving a flagged order, and returns and exchanges (also opened from the order page or a row's
// menu, flag or not). Situations on the left, returns and exchanges first, closing the flag after; the chosen one's
// details on the right, and a plain "what happens" before anything is saved.
//   at the door        refused (paid something, or nothing) · says they never ordered · damaged or wrong product
//   delivered          damaged or wrong product · wants an exchange · wants to return · compensate
//   close the flag     back to work · delivered directly · cancel · delete
// Damaged or wrong and exchanges are planned item by item: keep it, send it back, or exchange it for the same product
// (a good one), another colour or size, or another product.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ProductPicker } from '../../components/ProductPicker.tsx';
import { Button, ErrorNote, Input, Select, Spinner, clsx } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { label, taka } from '../../lib/format.ts';
import { STAGE_NAME } from './events.ts';

type Item = { id: string; title: string; variant_title: string | null; thumbnail: string | null; quantity: number; unit_price: number | string; variant_id: string | null;
  product_id: string | null; delivered_quantity: number; shipped_quantity: number; returned_quantity: number };
type Detail = {
  order: { id: string; display_id: number; stage: string; status: string; total: number | string; shipping_total: number | string; customer_phone: string; customer_name: string;
    items: Item[]; parcels: { status: string }[]; flags: { type: string; note: string | null; follow_up_on: string | null; status: string }[];
    returns: { status: string; items: { order_item_id: string; quantity: number }[] }[] };
  money: { outstanding: number; refundable: number }; actions: string[];
};
type Outcome = 'problem' | 'exchange' | 'unwanted' | 'compensate' | 'refused' | 'denied' | 'return' | 'delivered' | 'cancel' | 'delete';
type Opt = { v: Outcome; title: string; hint: string; icon: string; tone: string };
// A product to send instead.
type Repl = { variant_id: string | null; title: string; variant_title: string | null; thumbnail: string | null; unit_price: number };
type Action = 'keep' | 'back' | 'exchange';
type LinePlan = { action: Action; qty: number; with: 'same' | 'variant' | 'product'; pick: Repl | null };

const TONE = { green: 'bg-[#EAF9D6] text-[#3F7A0A]', red: 'bg-red-50 text-red-600', orange: 'bg-orange-50 text-orange-600', purple: 'bg-purple-50 text-purple-700',
  teal: 'bg-teal-50 text-teal-700', sky: 'bg-sky-50 text-sky-700', amber: 'bg-amber-50 text-amber-700' };
const OPTS: Record<Outcome, Opt> = {
  problem: { v: 'problem', title: 'Damaged or wrong product', hint: 'Keep some, send some back, or exchange them', icon: '⚠', tone: TONE.red },
  exchange: { v: 'exchange', title: 'Wants an exchange', hint: 'A good one, another colour or size, or another product', icon: '⇄', tone: TONE.purple },
  unwanted: { v: 'unwanted', title: 'Wants to return it', hint: 'It comes back; money back', icon: '↩', tone: TONE.teal },
  compensate: { v: 'compensate', title: 'Compensate, they keep it', hint: 'Some money back, nothing returns', icon: '৳', tone: TONE.green },
  refused: { v: 'refused', title: 'Refused at the door', hint: 'All of it comes back; paid something, or nothing', icon: '⤺', tone: TONE.orange },
  denied: { v: 'denied', title: 'Says they never ordered', hint: 'It comes back; the delivery charge is our loss', icon: '⊘', tone: TONE.red },
  return: { v: 'return', title: 'Back to work', hint: 'Clear the flag; it goes back to its stage', icon: '↺', tone: TONE.sky },
  delivered: { v: 'delivered', title: 'Delivered directly', hint: 'Sent by us: the cost and the money collected', icon: '✓', tone: TONE.green },
  cancel: { v: 'cancel', title: 'Cancel the order', hint: 'Stock goes back on sale', icon: '✕', tone: TONE.amber },
  delete: { v: 'delete', title: 'Delete the order', hint: 'Entered by mistake', icon: '🗑', tone: TONE.red },
};
const METHODS = [['cash', 'Cash'], ['bkash', 'bKash'], ['nagad', 'Nagad'], ['bank', 'Bank'], ['card', 'Card'], ['other', 'Other']];
const PLANNED: Outcome[] = ['problem', 'exchange', 'unwanted'];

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
  const live = o && o.status !== 'cancelled';
  const delivered = !!live && o!.parcels.some((p) => p.status === 'delivered');
  const atDoorPossible = !!live && !delivered && o!.parcels.some((p) => p.status === 'shipped');
  // A parcel on its way back (refused, or the courier returned it): it's received, then cancelled or sent again.
  const comingBack = !!o && o.parcels.some((p) => p.status === 'returning');
  const returning: Outcome[] = atDoorPossible ? ['problem', 'refused', 'denied'] : delivered ? ['problem', 'exchange', 'unwanted', 'compensate'] : [];
  // Only what can be done from here: cancel while nothing is with the courier or delivered, deliver directly while it's
  // open and nothing is delivered or coming back.
  const closing: Outcome[] = mode === 'resolve' ? (['return', 'delivered', 'cancel', 'delete'] as Outcome[]).filter((v) =>
    (v !== 'delete' || canDelete) && (v !== 'cancel' || !!q.data?.actions.includes('cancel'))
    && (v !== 'delivered' || (!!o && ['pending', 'confirmed'].includes(o.status) && !delivered && !comingBack))) : [];

  const [outcome, setOutcome] = useState<Outcome | null>(null);
  useEffect(() => {
    if (!o || outcome) return;
    const types = flags.map((f) => f.type);
    const pick: Outcome | undefined = types.includes('customer_return') && delivered ? 'unwanted'
      : types.includes('wrong_item') && (delivered || atDoorPossible) ? 'problem' : undefined;
    setOutcome(pick ?? returning[0] ?? closing[0] ?? null);
  }, [o]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- form state
  const [note, setNote] = useState('');
  const [cost, setCost] = useState(''); const [paid, setPaid] = useState(''); const [method, setMethod] = useState('cash');
  const [doorPaid, setDoorPaid] = useState(false); const [doorAmount, setDoorAmount] = useState(''); const [doorMethod, setDoorMethod] = useState('cod');
  const [block, setBlock] = useState(false);
  const [keepAdvance, setKeepAdvance] = useState(true);
  const [problem, setProblem] = useState<'damaged' | 'wrong_item'>('damaged');
  const [plan, setPlan] = useState<Record<string, LinePlan>>({});
  const [writeOff, setWriteOff] = useState(true);
  const [received, setReceived] = useState(false);
  const [free, setFree] = useState(true);
  const [replDelivery, setReplDelivery] = useState('0');
  const [backAmt, setBackAmt] = useState<string | null>(null);
  const [backMethod, setBackMethod] = useState('bkash');
  const [backWhen, setBackWhen] = useState<'on_receipt' | 'now'>('on_receipt');
  const [tripPays, setTripPays] = useState<'us' | 'them'>('us'); const [tripAmt, setTripAmt] = useState(''); const [tripCost, setTripCost] = useState('');
  const [collected, setCollected] = useState<string | null>(null); const [doorPays, setDoorPays] = useState<'paid' | 'nothing'>('paid');
  const [compAmt, setCompAmt] = useState(''); const [compMethod, setCompMethod] = useState('bkash');

  // Units that can still come back per line: delivered (or, at the door, on the way), less returned and on their way back.
  const items = o?.items ?? [];
  const atDoor = atDoorPossible && outcome === 'problem';
  const pending = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of o?.returns ?? []) if (r.status === 'requested') for (const l of r.items) m.set(l.order_item_id, (m.get(l.order_item_id) ?? 0) + l.quantity);
    return m;
  }, [o]);
  const maxOf = (i: Item) => Math.max(0, (atDoor ? i.shipped_quantity : i.delivered_quantity) - i.returned_quantity - (pending.get(i.id) ?? 0));
  const lines = items.filter((i) => maxOf(i) > 0);

  // Fresh defaults for each situation.
  useEffect(() => {
    if (!o || !outcome) return;
    const one = lines.length === 1;
    setPlan(Object.fromEntries(lines.map((i) => [i.id, { action: (one ? (outcome === 'unwanted' ? 'back' : 'exchange') : 'keep') as Action, qty: maxOf(i), with: 'same' as const, pick: null }])));
    setProblem('damaged'); setWriteOff(true); setReceived(false);
    setFree(outcome === 'problem' && !atDoorPossible);
    setReplDelivery(outcome === 'exchange' ? String(Number(o.shipping_total)) : '0');
    setBackAmt(null); setBackWhen(outcome === 'exchange' ? 'now' : 'on_receipt');
    setTripPays('us'); setTripAmt(''); setTripCost('');
    setCollected(null); setDoorPays('paid');
    setDoorPaid(false); setDoorAmount(String(Number(o.shipping_total) || ''));
    if (outcome === 'delivered') setPaid(String(Number(money.outstanding) || ''));
  }, [outcome, o?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setWriteOff(problem === 'damaged'); }, [problem]);

  // ---- the plan's sums
  const price = (i: Item) => Number(i.unit_price);
  const planned = lines.map((i) => ({ i, p: plan[i.id] })).filter((x) => x.p);
  const backs = planned.filter((x) => x.p.action === 'back');
  const swaps = planned.filter((x) => x.p.action === 'exchange');
  const newOf = (x: { i: Item; p: LinePlan }): Repl | null => x.p.with === 'same'
    ? { variant_id: x.i.variant_id, title: x.i.title, variant_title: x.i.variant_title, thumbnail: x.i.thumbnail, unit_price: price(x.i) } : x.p.pick;
  const comesBack = [...backs, ...swaps].map((x) => ({ order_item_id: x.i.id, quantity: x.p.qty }));
  const units = comesBack.reduce((s, l) => s + l.quantity, 0);
  const backValue = backs.reduce((s, x) => s + price(x.i) * x.p.qty, 0);
  // Exchanges: free (our fault, already paid), the difference (their choice), or full price (at the door: never paid).
  const diffMode = outcome === 'exchange';
  const replLines = swaps.map((x) => {
    const n = newOf(x);
    const unit = !n ? 0 : free ? 0 : diffMode ? Math.max(0, n.unit_price - price(x.i)) : n.unit_price;
    return n ? { ...n, quantity: x.p.qty, unit } : null;
  });
  const replMissing = replLines.some((r) => !r);
  const cheaper = diffMode && !free ? swaps.reduce((s, x) => { const n = newOf(x); return s + (n ? Math.max(0, price(x.i) - n.unit_price) * x.p.qty : 0); }, 0) : 0;
  const replTotal = replLines.reduce((s, r) => s + (r ? r.unit * r.quantity : 0), 0) + (Number(replDelivery) || 0);
  // At the door: they pay for what they keep (and the delivery); everything else on this order is let go.
  const keptValue = items.reduce((s, i) => s + price(i) * (i.quantity - (plan[i.id] && plan[i.id].action !== 'keep' ? plan[i.id].qty : 0)), 0);
  const handedBack = items.reduce((s, i) => s + price(i) * (plan[i.id] && plan[i.id].action !== 'keep' ? plan[i.id].qty : 0), 0);
  // The order's total (delivery and any discount in it) less what goes back, less what they already paid; never more than they owe.
  const doorDefault = Math.min(money.outstanding, Math.max(0, Number(o?.total ?? 0) - handedBack - money.refundable));
  const doorCollected = doorPays === 'nothing' ? 0 : Number(collected ?? doorDefault) || 0;
  const waive = atDoor ? Math.max(0, money.outstanding - doorCollected) : 0;
  const moneyBackDefault = atDoor ? 0 : backValue + cheaper;
  const moneyBack = atDoor ? 0 : Number(backAmt ?? String(moneyBackDefault)) || 0;
  const backNow = !units || received || backWhen === 'now';

  const planned2 = PLANNED.includes(outcome as Outcome);
  const ready = !!outcome && (
    outcome === 'delivered' ? cost !== ''
      : outcome === 'refused' ? !doorPaid || Number(doorAmount) > 0
        : planned2 ? (units > 0 || moneyBack > 0) && !replMissing && (moneyBack <= 0 || canRefund) && moneyBack <= money.refundable + money.outstanding
          : outcome === 'compensate' ? canRefund && Number(compAmt) > 0 && Number(compAmt) <= money.refundable + money.outstanding
            : true);

  const body = () => {
    const n = note.trim() || null;
    switch (outcome) {
      case 'delivered': return { outcome, note: n, delivery_cost: Number(cost) || 0, payment: Number(paid) > 0 ? { amount: Number(paid), method } : null };
      case 'refused': return { outcome: 'send_back', reason: 'refused', note: n, paid: doorPaid && Number(doorAmount) > 0 ? { amount: Number(doorAmount), method: doorMethod } : null, keep_advance: keepAdvance };
      case 'denied': return { outcome: 'send_back', reason: 'denied', note: n, block, keep_advance: keepAdvance };
      case 'problem': case 'exchange': case 'unwanted': return {
        outcome: 'take_back', kind: outcome === 'problem' ? problem : outcome, note: n, items: comesBack,
        write_off: outcome === 'problem' && problem === 'damaged' && writeOff, received: !atDoor && units > 0 && received,
        customer_pays: !atDoor && tripPays === 'them' ? Number(tripAmt) || 0 : undefined, return_cost: tripCost ? Number(tripCost) : undefined,
        at_door: atDoor ? { collected: doorCollected } : null, waive: waive || undefined,
        replacement: swaps.length ? { free: false, delivery_charge: Number(replDelivery) || 0,
          items: replLines.map((r) => ({ variant_id: r!.variant_id, quantity: r!.quantity, unit_price: r!.unit, ...(r!.variant_id ? {} : { title: r!.title }) })) } : null,
        refund: moneyBack > 0 ? { amount: moneyBack, method: backMethod, when: backNow ? 'now' : 'on_receipt' } : null,
      };
      case 'compensate': return { outcome, note: n, amount: Number(compAmt), method: compMethod };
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

  // ---- what will happen, in plain words
  const what: ReactNode[] = [];
  const u = (n: number) => `${n} unit${n === 1 ? '' : 's'}`;
  if (outcome === 'refused' || outcome === 'denied') {
    what.push(<>The parcel comes back and waits in <b>Issues</b> until you mark it received. Then the stock goes back on the shelf and the order is cancelled.</>);
    what.push(outcome === 'refused' && doorPaid && Number(doorAmount) > 0 ? <><b>{taka(Number(doorAmount))}</b> paid at the door is kept. The courier's charge, less that, is the loss.</> : <>They pay nothing more: the courier's charge is the loss.</>);
    if (money.refundable > 0) what.push(keepAdvance ? <>The <b>{taka(money.refundable)}</b> they paid up front is kept.</> : <>The <b>{taka(money.refundable)}</b> they paid up front shows as a refund to make.</>);
    if (outcome === 'denied' && block) what.push(<>{o?.customer_phone} can no longer order on the website.</>);
  }
  if (planned2) {
    if (atDoor) {
      what.push(<>The parcel counts as delivered: the courier collects <b>{taka(doorCollected)}</b> for what they keep{waive > 0 ? <>, and the other <b>{taka(waive)}</b> on this order is let go</> : null}.</>);
    }
    if (backs.length) what.push(<><b>{u(backs.reduce((s, x) => s + x.p.qty, 0))}</b> sent back{outcome === 'problem' && problem === 'damaged' && writeOff ? <>, <b>written off as a loss</b> when they arrive</> : ', back on the shelf when they arrive'}.</>);
    if (swaps.length) {
      what.push(<><b>{u(swaps.reduce((s, x) => s + x.p.qty, 0))}</b> exchanged: the old {swaps.length > 1 ? 'ones come' : 'one comes'} back{outcome === 'problem' && problem === 'damaged' && writeOff ? ' (written off)' : ''}, and a replacement order goes to <b>To pack</b>
        {' '}({replTotal > 0 ? <>they pay <b>{taka(replTotal)}</b>{Number(replDelivery) > 0 ? ' with delivery' : ''}</> : <b>free</b>}), linked to #{displayId}.</>);
    }
    if (units && !atDoor) what.push(received ? <>It's already back with us.</> : <>Until it's back, the order waits in <b>Issues</b> with a Received button.</>);
    if (moneyBack > 0) what.push(<><b>{taka(moneyBack)}</b> back to them {backNow ? 'now' : <>when it's back</>}: off what they still owe ({taka(money.outstanding)}) first, the rest refunded by {label(backMethod)}.</>);
    if (!atDoor && tripPays === 'them' && Number(tripAmt) > 0) what.push(<>They pay <b>{taka(Number(tripAmt))}</b> toward the trip back.</>);
  }
  if (outcome === 'compensate') {
    const a = Number(compAmt) || 0;
    what.push(a > money.refundable + money.outstanding ? <>They've paid {taka(money.refundable)} and owe {taka(money.outstanding)}: compensate up to {taka(money.refundable + money.outstanding)}.</>
      : <><b>{taka(a)}</b> back to them: off what they owe first, the rest refunded by {label(compMethod)}. They keep the goods.</>);
  }
  if (outcome === 'return') what.push(<>The flag is cleared and the order carries on from {o ? STAGE_NAME[o.stage] ?? label(o.stage) : 'its stage'}.</>);
  if (outcome === 'cancel') what.push(<>The order is cancelled and its stock goes back on sale. Anything paid shows as a refund to make.</>);
  if (outcome === 'delete') what.push(<>The order disappears from every list and report. This can't be undone.</>);
  if (flags.length && outcome && outcome !== 'return' && outcome !== 'delete') what.push(<>The flag{flags.length > 1 ? 's are' : ' is'} resolved with a note saying what happened.</>);

  const submit = outcome === 'refused' || outcome === 'denied' ? 'Send it back'
    : planned2 ? (swaps.length ? (backs.length ? 'Start the return & exchange' : 'Start the exchange') : units ? 'Start the return' : 'Give money back')
      : outcome === 'compensate' ? 'Compensate' : outcome ? OPTS[outcome].title : 'Choose what happened';

  const optButton = (v: Outcome) => {
    const x = OPTS[v];
    const off = v === 'compensate' && !canRefund ? 'Needs the refund permission' : undefined;
    return (
      <button key={v} type="button" aria-pressed={outcome === v} disabled={!!off} title={off} onClick={() => setOutcome(v)}
        className={clsx('flex w-full items-start gap-3 rounded-xl border px-3 py-2.5 text-left transition disabled:cursor-not-allowed disabled:opacity-40',
          outcome === v ? 'border-brand bg-white shadow-sm ring-2 ring-brand-lime/40' : 'border-transparent hover:border-line hover:bg-white')}>
        <span className={clsx('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-sm', x.tone)} aria-hidden>{x.icon}</span>
        <span className="min-w-0"><span className="block text-sm font-semibold text-ink">{x.title}</span><span className="block text-xs leading-snug text-ink-mute">{x.hint}</span></span>
      </button>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-obsidian/55 p-2 backdrop-blur-[2px] md:p-6" onMouseDown={(e) => e.target === e.currentTarget && !save.isPending && onClose()}>
      <div role="dialog" aria-modal aria-label={`Resolve order #${displayId}`} className="flex h-[min(94vh,880px)] w-full max-w-6xl flex-col overflow-hidden rounded-2xl bg-canvas shadow-2xl">
        <header className="flex shrink-0 items-center gap-3 bg-[#151517] px-5 py-3.5 text-white">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-500/15 text-red-300" aria-hidden>⚑</span>
          <div className="min-w-0">
            <h2 className="text-[17px] font-bold tracking-tight">{mode === 'returns' ? 'Return or exchange' : 'Resolve'} · #{displayId}</h2>
            <p className="truncate text-xs text-zinc-400">{o ? `${o.customer_name} · ${STAGE_NAME[o.stage] ?? label(o.stage)} · ${taka(Number(o.total))} · paid ${taka(money.refundable)}${money.outstanding ? ` · owes ${taka(money.outstanding)}` : ''}` : 'Loading…'}</p>
          </div>
          <button onClick={onClose} className="ml-auto rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white" aria-label="Close">✕</button>
        </header>
        {flags.length > 0 && (
          <div className="shrink-0 space-y-0.5 border-b border-red-100 bg-red-50 px-5 py-2 text-sm text-red-800">
            {flags.map((f, k) => <div key={k}>⚑ <b>{label(f.type)}</b>{f.note ? `: ${f.note}` : ''}{f.follow_up_on ? <span className="text-red-600/70"> · follow up {f.follow_up_on}</span> : null}</div>)}
          </div>
        )}
        {!o ? <div className="p-10">{q.error ? <ErrorNote error={q.error} /> : <Spinner />}</div> : (
          <div className="grid min-h-0 flex-1 md:grid-cols-[17.5rem_1fr]">
            {/* the situations: returns and exchanges first, closing the flag after */}
            <nav className="min-h-0 space-y-5 overflow-y-auto border-r border-line bg-[#F3F2ED] p-3">
              <section>
                <Hd>{atDoorPossible ? 'At the door' : 'Return or exchange'}</Hd>
                {returning.length ? <div className="space-y-1">{returning.map(optButton)}</div>
                  : <p className="px-2 text-xs leading-relaxed text-ink-mute">{comingBack
                    ? 'It\'s on its way back. When it arrives, mark it Received back (the order is cancelled) or Received, send again.'
                    : 'Returns and exchanges open once the order is with the courier or delivered.'}</p>}
              </section>
              {closing.length > 0 && <section><Hd>Close the flag</Hd><div className="space-y-1">{closing.map(optButton)}</div></section>}
            </nav>

            {/* the chosen situation */}
            <div className="flex min-h-0 flex-col">
              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
                {outcome && <div className="flex items-center gap-3">
                  <span className={clsx('flex h-10 w-10 items-center justify-center rounded-xl text-base', OPTS[outcome].tone)} aria-hidden>{OPTS[outcome].icon}</span>
                  <div><h3 className="text-lg font-bold tracking-tight">{OPTS[outcome].title}</h3><p className="text-sm text-ink-mute">{OPTS[outcome].hint}</p></div>
                </div>}

                {outcome === 'problem' && (
                  <Box>
                    <Row label="What's wrong"><Seg value={problem} onChange={(v) => setProblem(v as typeof problem)} options={[['damaged', 'Damaged'], ['wrong_item', 'Wrong product']]} /></Row>
                    {atDoor && <p className="rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-900">The courier is at the door. Decide each item: they <b>keep</b> it and pay for it, <b>send it back</b> with the courier, or <b>exchange</b> it (it comes back and the right one goes out).</p>}
                  </Box>
                )}

                {planned2 && (
                  <Box title={outcome === 'exchange' ? 'What they want to change' : outcome === 'unwanted' ? 'What comes back' : 'Each item'}>
                    {!lines.length ? <p className="text-sm text-ink-mute">Everything is already back or on its way back.</p> : (
                      <div className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-white">
                        {lines.map((i) => <PlanRow key={i.id} item={i} max={maxOf(i)} plan={plan[i.id]} set={(p) => setPlan({ ...plan, [i.id]: p })}
                          actions={outcome === 'exchange' ? ['keep', 'exchange'] : outcome === 'unwanted' ? ['keep', 'back'] : ['keep', 'back', 'exchange']} />)}
                      </div>
                    )}
                    {outcome === 'problem' && problem === 'damaged' && units > 0 && <Check on={writeOff} set={setWriteOff}>Write off what comes back as a loss</Check>}
                  </Box>
                )}

                {planned2 && swaps.length > 0 && (
                  <Box title="The replacement">
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                      <Check on={free} set={setFree}>Free of charge{outcome === 'problem' ? ' (our mistake)' : ''}</Check>
                      <label className="flex items-center gap-2 text-sm text-ink-soft">Delivery charge
                        <span className="w-24"><Input type="number" min={0} value={replDelivery} onChange={(e) => setReplDelivery(e.target.value)} /></span></label>
                    </div>
                    <p className="text-xs text-ink-mute">{free ? 'Nothing to pay for the replacement items.' : diffMode ? 'They pay the difference when the new one costs more; when it costs less, the difference goes back to them.'
                      : atDoor ? 'Charged at full price: the old one was never paid for.' : 'Charged at full price.'} Replacement total: <b className="text-ink">{taka(replTotal)}</b>.</p>
                  </Box>
                )}

                {atDoor && (
                  <Box title="Paid at the door">
                    <Seg value={doorPays} onChange={(v) => setDoorPays(v as typeof doorPays)} options={[['paid', 'They paid'], ['nothing', 'They paid nothing']]} />
                    {doorPays === 'paid' && (
                      <Row label="Collected by the courier (৳)">
                        <span className="w-36"><Input type="number" min={0} value={collected ?? String(doorDefault)} onChange={(e) => setCollected(e.target.value)} /></span>
                        <span className="text-xs text-ink-mute">What they keep ({taka(keptValue)}) + delivery ({taka(Number(o.shipping_total))}){money.refundable > 0 ? `, less ${taka(money.refundable)} paid` : ''}</span>
                      </Row>
                    )}
                  </Box>
                )}

                {planned2 && !atDoor && (units > 0 || cheaper > 0) && (
                  <Box title="Money and the trip back">
                    {(backValue > 0 || cheaper > 0 || backAmt !== null) && (
                      <Row label="Back to them (৳)">
                        <span className="w-32"><Input type="number" min={0} value={backAmt ?? String(moneyBackDefault)} onChange={(e) => setBackAmt(e.target.value)} /></span>
                        <span className="w-32"><Select value={backMethod} onChange={(e) => setBackMethod(e.target.value)}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></span>
                        {units > 0 && !received && <Seg value={backWhen} onChange={(v) => setBackWhen(v as typeof backWhen)} options={[['on_receipt', "When it's back"], ['now', 'Now']]} />}
                      </Row>
                    )}
                    {!canRefund && moneyBack > 0 && <p className="text-xs text-amber-700">Giving money back needs the refund permission: set it to 0, or ask someone who has it.</p>}
                    {units > 0 && <Row label="The trip back">
                      <Seg value={tripPays} onChange={(v) => setTripPays(v as typeof tripPays)} options={[['us', 'We pay it'], ['them', 'They pay']]} />
                      {tripPays === 'them' && <span className="w-28"><Input type="number" min={0} placeholder="৳" value={tripAmt} onChange={(e) => setTripAmt(e.target.value)} /></span>}
                      <span className="w-32"><Input type="number" min={0} placeholder="Costs us ৳" value={tripCost} onChange={(e) => setTripCost(e.target.value)} /></span>
                    </Row>}
                    {units > 0 && <Check on={received} set={setReceived}>It's already back with us</Check>}
                  </Box>
                )}

                {outcome === 'refused' && (
                  <Box>
                    <Seg value={doorPaid ? 'paid' : 'free'} onChange={(v) => setDoorPaid(v === 'paid')} options={[['free', 'Returned without paying'], ['paid', 'Paid something, then returned']]} />
                    {doorPaid && <Row label="They paid (৳)">
                      <span className="w-32"><Input type="number" min={0} value={doorAmount} onChange={(e) => setDoorAmount(e.target.value)} /></span>
                      <span className="w-44"><Select value={doorMethod} onChange={(e) => setDoorMethod(e.target.value)}><option value="cod">To the courier (cash)</option>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></span>
                    </Row>}
                  </Box>
                )}
                {outcome === 'denied' && <Box><Check on={block} set={setBlock}>Block {o.customer_phone} from ordering on the website</Check></Box>}
                {(outcome === 'refused' || outcome === 'denied') && money.refundable > 0 && (
                  <Box title={`They paid ${taka(money.refundable)} up front`}>
                    <Seg value={keepAdvance ? 'keep' : 'refund'} onChange={(v) => setKeepAdvance(v === 'keep')} options={[['keep', 'Keep it (covers the trip)'], ['refund', 'Give it back']]} />
                  </Box>
                )}
                {outcome === 'compensate' && (
                  <Box><Row label="Amount (৳)">
                    <span className="w-32"><Input type="number" min={0} value={compAmt} onChange={(e) => setCompAmt(e.target.value)} autoFocus /></span>
                    <span className="w-32"><Select value={compMethod} onChange={(e) => setCompMethod(e.target.value)}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></span>
                  </Row></Box>
                )}
                {outcome === 'delivered' && (
                  <Box>
                    <Row label="Delivery cost (৳)"><span className="w-32"><Input type="number" min={0} value={cost} onChange={(e) => setCost(e.target.value)} placeholder="What it cost" /></span></Row>
                    <Row label="Money collected (৳)">
                      <span className="w-32"><Input type="number" min={0} value={paid} onChange={(e) => setPaid(e.target.value)} /></span>
                      <span className="w-32"><Select value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></span>
                    </Row>
                  </Box>
                )}

                {what.length > 0 && (
                  <div className="rounded-xl border border-line bg-white px-4 py-3">
                    <Hd>What happens</Hd>
                    <ul className="space-y-1.5 text-sm text-ink-soft">{what.map((w, k) => <li key={k} className="flex gap-2"><span className="text-brand">●</span><span>{w}</span></li>)}</ul>
                  </div>
                )}
                <ErrorNote error={save.error} />
              </div>
              <footer className="flex shrink-0 items-center gap-2 border-t border-line bg-white px-5 py-3">
                <span className="flex-1"><Input placeholder="Note (optional): what happened" value={note} onChange={(e) => setNote(e.target.value)} /></span>
                <Button onClick={onClose}>Cancel</Button>
                <Button variant={outcome === 'delete' ? 'danger' : 'primary'} loading={save.isPending} disabled={!ready}
                  onClick={() => (outcome !== 'delete' || confirm(`Delete order #${displayId}? This can't be undone.`)) && save.mutate()}>{submit}</Button>
              </footer>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// One item's plan: keep, send back or exchange (how many, and for what).
function PlanRow({ item: i, max, plan, set, actions }: { item: Item; max: number; plan?: LinePlan; set: (p: LinePlan) => void; actions: Action[] }) {
  if (!plan) return null;
  const NAMES: Record<Action, string> = { keep: 'Keep', back: 'Send back', exchange: 'Exchange' };
  return (
    <div className={clsx('space-y-2.5 px-3 py-3', plan.action !== 'keep' && 'bg-brand-soft/30')}>
      <div className="flex flex-wrap items-center gap-3">
        {i.thumbnail ? <img src={i.thumbnail} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" /> : <span className="h-10 w-10 shrink-0 rounded-lg bg-slate-100" />}
        <span className="min-w-[10rem] flex-1">
          <span className="block text-sm font-medium text-ink">{i.title}{i.variant_title && <span className="font-normal text-ink-mute"> · {i.variant_title}</span>}</span>
          <span className="block text-xs text-ink-mute">{taka(Number(i.unit_price))} each · {max} unit{max === 1 ? '' : 's'}</span>
        </span>
        <Seg value={plan.action} onChange={(v) => set({ ...plan, action: v as Action })} options={actions.map((a) => [a, NAMES[a]])} />
        {plan.action !== 'keep' && max > 1 && (
          <label className="flex items-center gap-1.5 text-xs text-ink-mute">
            <span className="w-16"><Input type="number" min={1} max={max} value={plan.qty} aria-label="How many" onChange={(e) => set({ ...plan, qty: Math.max(1, Math.min(max, Number(e.target.value))) })} /></span>of {max}
          </label>
        )}
      </div>
      {plan.action === 'exchange' && (
        <div className="ml-[3.25rem] space-y-2">
          <Seg small value={plan.with} onChange={(v) => set({ ...plan, with: v as LinePlan['with'], pick: null })}
            options={[['same', 'The same, a good one'], ['variant', 'Another colour / size'], ['product', 'Another product']]} />
          {plan.with === 'variant' && (i.product_id ? <VariantPick productId={i.product_id} not={i.variant_id} value={plan.pick} onPick={(r) => set({ ...plan, pick: r })} />
            : <p className="text-xs text-ink-mute">A custom item has no colours or sizes: choose another product.</p>)}
          {plan.with === 'product' && (plan.pick
            ? <Chosen r={plan.pick} onClear={() => set({ ...plan, pick: null })} />
            : <ProductPicker placeholder="Search the product to send instead…" onPick={(v) => set({ ...plan, pick: { variant_id: v.variant_id, title: v.title, variant_title: v.variant_title, thumbnail: v.thumbnail, unit_price: v.price } })} />)}
        </div>
      )}
    </div>
  );
}

// The same product's other colours and sizes.
function VariantPick({ productId, not, value, onPick }: { productId: string; not: string | null; value: Repl | null; onPick: (r: Repl) => void }) {
  const p = useQuery({ queryKey: ['product', productId], queryFn: () => api<{ product: { title: string; thumbnail: string | null; variants: { id: string; title: string; price: number; available: number | null; image_url: string | null }[] } }>(`/admin/products/${productId}`) });
  const vs = (p.data?.product.variants ?? []).filter((v) => v.id !== not);
  if (p.isLoading) return <p className="text-xs text-ink-mute">Loading its colours and sizes…</p>;
  if (!vs.length) return <p className="text-xs text-ink-mute">This product has no other colour or size: choose another product.</p>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {vs.map((v) => {
        const on = value?.variant_id === v.id;
        return (
          <button key={v.id} type="button" aria-pressed={on} disabled={v.available !== null && v.available <= 0}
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

const Hd = ({ children }: { children: ReactNode }) => <h4 className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-wider text-ink-mute">{children}</h4>;
const Box = ({ title, children }: { title?: string; children: ReactNode }) => (
  <section className="space-y-3 rounded-xl border border-line bg-white p-4">{title && <h4 className="text-sm font-semibold text-ink">{title}</h4>}{children}</section>
);
const Row = ({ label: l, children }: { label: string; children: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-x-3 gap-y-2"><span className="w-44 shrink-0 text-sm text-ink-soft">{l}</span>{children}</div>
);
function Check({ on, set, children }: { on: boolean; set: (v: boolean) => void; children: ReactNode }) {
  return <label className="flex cursor-pointer items-center gap-2 text-sm text-ink-soft"><input type="checkbox" className="h-4 w-4 accent-brand" checked={on} onChange={(e) => set(e.target.checked)} />{children}</label>;
}
function Seg({ value, onChange, options, small }: { value: string; onChange: (v: string) => void; options: [string, string][]; small?: boolean }) {
  return (
    <div role="group" className="inline-flex flex-wrap gap-0.5 rounded-lg border border-line bg-white p-0.5">
      {options.map(([v, l]) => (
        <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)}
          className={clsx('rounded-md transition', small ? 'px-2.5 py-1 text-xs' : 'px-3 py-1.5 text-sm',
            value === v ? 'bg-brand-lime font-semibold text-brand-limeFg shadow-sm' : 'text-ink-soft hover:bg-slate-100 hover:text-ink')}>{l}</button>
      ))}
    </div>
  );
}
