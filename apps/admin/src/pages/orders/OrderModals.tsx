// The Orders page's windows and row buttons: resolving a flagged order, the packing list for the ticked orders (to
// print or send), and each row's action button with its "⋯" menu.
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Button, ErrorNote, Input, Modal, Select, Textarea, clsx } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { label, taka } from '../../lib/format.ts';

// ---------------------------------------------------------------- the row's action: a main button and a "⋯" menu

export type Step = { label: string; run: () => void; danger?: boolean; disabled?: boolean; hint?: string };

export function RowAction({ steps, busy }: { steps: Step[]; busy?: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const [main, ...more] = steps;
  if (!main) return null;
  return (
    <span ref={box} className="relative inline-flex items-stretch" onClick={(e) => e.stopPropagation()}>
      <button type="button" disabled={main.disabled || busy} title={main.hint} onClick={main.run}
        className={clsx('inline-flex h-7 items-center gap-1.5 whitespace-nowrap border border-line bg-white px-2.5 text-xs font-medium text-ink shadow-sm transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-50',
          more.length ? 'rounded-l-lg' : 'rounded-lg')}>
        {busy && <span className="h-3 w-3 animate-spin rounded-full border-2 border-current border-r-transparent" />}
        {main.label}
      </button>
      {more.length > 0 && (
        <button type="button" aria-label="More actions" aria-expanded={open} onClick={() => setOpen((v) => !v)}
          className="inline-flex h-7 w-6 items-center justify-center rounded-r-lg border border-l-0 border-line bg-white text-ink-mute shadow-sm transition hover:bg-slate-100 hover:text-ink">⋯</button>
      )}
      {open && (
        <span role="menu" className="absolute right-0 top-full z-30 mt-1 w-48 overflow-hidden rounded-lg border border-line bg-white py-1 text-left shadow-lg">
          {more.map((s) => (
            <button key={s.label} type="button" role="menuitem" disabled={s.disabled} title={s.hint} onClick={() => { setOpen(false); s.run(); }}
              className={clsx('block w-full px-3 py-1.5 text-left text-xs transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40', s.danger ? 'text-red-600' : 'text-ink')}>
              {s.label}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

// ---------------------------------------------------------------- resolving a flagged order

export type FlaggedOrder = { id: string; display_id: number; outstanding: number; open_flags: { type: string; note: string | null; follow_up_on?: string | null }[] };
type Outcome = 'return' | 'delivered' | 'cancel' | 'delete';
const METHODS = [['cash', 'Cash'], ['bkash', 'bKash'], ['nagad', 'Nagad'], ['bank', 'Bank'], ['card', 'Card'], ['other', 'Other']];

export function ResolveModal({ order, onClose, onDone, canDelete }: { order: FlaggedOrder | null; onClose: () => void; onDone: (deleted: boolean) => void; canDelete: boolean }) {
  const [outcome, setOutcome] = useState<Outcome>('return');
  const [note, setNote] = useState('');
  const [cost, setCost] = useState('');
  const [paid, setPaid] = useState('');
  const [method, setMethod] = useState('cash');
  useEffect(() => { if (order) { setOutcome('return'); setNote(''); setCost(''); setPaid(String(Number(order.outstanding) || '')); setMethod('cash'); } }, [order?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => post(`/admin/orders/${order!.id}/resolve`, outcome === 'delivered'
      ? { outcome, note: note || null, delivery_cost: Number(cost) || 0, payment: Number(paid) > 0 ? { amount: Number(paid), method } : null }
      : { outcome, note: note || null }),
    onSuccess: () => onDone(outcome === 'delete'),
  });
  useEffect(() => { save.reset(); }, [order?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const options: { v: Outcome; title: string; hint: string; icon: string; tone: string }[] = [
    { v: 'return', title: 'Back to work', hint: 'Clear the flag; the order goes back to its stage', icon: '↺', tone: 'bg-sky-50 text-sky-700' },
    { v: 'delivered', title: 'Delivered directly', hint: 'Sent by us: record the cost and the money collected', icon: '✓', tone: 'bg-[#EAF9D6] text-[#3F7A0A]' },
    { v: 'cancel', title: 'Cancel the order', hint: 'Stock goes back on sale; any refund can follow', icon: '✕', tone: 'bg-amber-50 text-amber-700' },
    ...(canDelete ? [{ v: 'delete' as Outcome, title: 'Delete the order', hint: 'Entered by mistake: removed from every list and report', icon: '🗑', tone: 'bg-red-50 text-red-600' }] : []),
  ];
  const ready = outcome !== 'delivered' || cost !== '';
  return (
    <Modal open={!!order} onClose={onClose} title={`Resolve order #${order?.display_id ?? ''}`}
      footer={<><Button onClick={onClose}>Cancel</Button>
        <Button variant={outcome === 'delete' ? 'danger' : 'primary'} loading={save.isPending} disabled={!ready}
          onClick={() => (outcome !== 'delete' || confirm(`Delete order #${order?.display_id}? This can't be undone.`)) && save.mutate()}>
          {options.find((o) => o.v === outcome)?.title}</Button></>}>
      {!!order?.open_flags.length && (
        <div className="mb-4 space-y-1 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
          {order.open_flags.map((f, k) => <div key={k}>⚑ <b>{label(f.type)}</b>{f.note ? `: ${f.note}` : ''}{f.follow_up_on ? <span className="text-red-600/70"> · follow up {f.follow_up_on}</span> : null}</div>)}
        </div>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        {options.map((o) => (
          <button key={o.v} type="button" aria-pressed={outcome === o.v} onClick={() => setOutcome(o.v)}
            className={clsx('flex items-start gap-3 rounded-xl border p-3 text-left transition', outcome === o.v ? 'border-brand bg-brand-soft ring-2 ring-brand-lime/40' : 'border-line hover:bg-slate-50')}>
            <span className={clsx('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-sm', o.tone)} aria-hidden>{o.icon}</span>
            <span><span className="block text-sm font-medium text-ink">{o.title}</span><span className="block text-xs text-ink-mute">{o.hint}</span></span>
          </button>
        ))}
      </div>
      {outcome === 'delivered' && (
        <div className="mt-4 grid gap-3 rounded-xl border border-line p-3 sm:grid-cols-3">
          <label className="block space-y-1"><span className="text-xs font-medium text-ink-soft">Delivery cost (৳)</span>
            <Input type="number" min={0} value={cost} onChange={(e) => setCost(e.target.value)} placeholder="What it cost to send" autoFocus /></label>
          <label className="block space-y-1"><span className="text-xs font-medium text-ink-soft">Money collected (৳)</span>
            <Input type="number" min={0} value={paid} onChange={(e) => setPaid(e.target.value)} /></label>
          <label className="block space-y-1"><span className="text-xs font-medium text-ink-soft">By</span>
            <Select value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></label>
          <p className="text-xs text-ink-mute sm:col-span-3">Still owed: {taka(order?.outstanding)}. The cost becomes the order's delivery charge in its profit, and the order is settled.</p>
        </div>
      )}
      <div className="mt-4"><Textarea className="min-h-[60px]" placeholder="Note (optional): what happened" value={note} onChange={(e) => setNote(e.target.value)} /></div>
      <div className="mt-3"><ErrorNote error={save.error} /></div>
    </Modal>
  );
}

// ---------------------------------------------------------------- the packing list for the ticked orders

export type PickLine = { title: string; variant_title: string | null; sku: string | null; thumbnail?: string | null; quantity: number; orders: number[] };

export function packingText(lines: PickLine[], orders: number[]) {
  const units = lines.reduce((n, l) => n + l.quantity, 0);
  return [`Packing list · ${orders.length} order${orders.length === 1 ? '' : 's'}`, orders.map((n) => `#${n}`).join(', '), '',
    ...lines.map((l) => `• ${l.quantity} × ${l.title}${l.variant_title ? ` · ${l.variant_title}` : ''}${l.sku ? ` [${l.sku}]` : ''}  (#${l.orders.join(', #')})`),
    '', `Total: ${units} unit${units === 1 ? '' : 's'}`].join('\n');
}

export function PackingListModal({ open, ids, orderNumbers, onClose, onPrint }: {
  open: boolean; ids: string[]; orderNumbers: number[]; onClose: () => void; onPrint: (lines: PickLine[]) => void;
}) {
  const q = useQuery({ queryKey: ['pick', [...ids].sort().join()], enabled: open && ids.length > 0,
    queryFn: () => api<{ items: PickLine[] }>('/admin/orders/pick-list', { query: { ids } }) });
  const lines = q.data?.items ?? [];
  const text = packingText(lines, orderNumbers);
  const units = lines.reduce((n, l) => n + l.quantity, 0);
  return (
    <Modal open={open} onClose={onClose} wide title={`Packing list · ${orderNumbers.length} order${orderNumbers.length === 1 ? '' : 's'}`}
      footer={<>
        <span className="mr-auto self-center text-sm text-ink-mute">{units} unit{units === 1 ? '' : 's'} to take off the shelf</span>
        <Button disabled={!lines.length} onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener')}>WhatsApp</Button>
        <Button disabled={!lines.length} onClick={() => { window.location.href = `mailto:?subject=${encodeURIComponent(`Packing list · ${orderNumbers.length} orders`)}&body=${encodeURIComponent(text)}`; }}>Email</Button>
        <Button variant="primary" disabled={!lines.length} onClick={() => onPrint(lines)}>Print</Button>
      </>}>
      <p className="mb-3 text-xs text-ink-mute">Orders {orderNumbers.map((n) => `#${n}`).join(', ')}</p>
      {q.isLoading ? <p className="py-6 text-center text-sm text-ink-mute">Loading…</p> : !lines.length ? (
        <p className="py-6 text-center text-sm text-ink-mute">Nothing left to pack: these orders are already in parcels.</p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {lines.map((l, k) => (
            <li key={k} className="flex items-center gap-3 px-3 py-2.5">
              {l.thumbnail ? <img src={l.thumbnail} alt="" className="h-10 w-10 shrink-0 rounded-lg object-cover" /> : <span className="h-10 w-10 shrink-0 rounded-lg bg-slate-100" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-ink">{l.title}{l.variant_title && <span className="font-normal text-ink-mute"> · {l.variant_title}</span>}</span>
                <span className="block truncate text-xs text-ink-mute">{l.sku ? `${l.sku} · ` : ''}#{l.orders.join(', #')}</span>
              </span>
              <span className="shrink-0 text-lg font-semibold tabular-nums">× {l.quantity}</span>
            </li>
          ))}
        </ul>
      )}
      <ErrorNote error={q.error} />
    </Modal>
  );
}

// The printed packing list (shown only when printing).
export function PackingListPrint({ lines, orders, store }: { lines: PickLine[]; orders: number[]; store: string }) {
  return (
    <div className="hidden p-8 text-sm print:block">
      <div className="flex justify-between border-b pb-2"><div className="text-lg font-bold">{store}</div><div className="text-right"><div className="font-bold">Packing list</div><div>{new Date().toLocaleString('en-GB')}</div></div></div>
      <p className="mt-2">Orders {orders.map((n) => `#${n}`).join(', ')}</p>
      <table className="mt-4 w-full"><thead><tr className="border-b text-left"><th className="py-1">☐</th><th>Item</th><th>SKU</th><th>Orders</th><th className="text-right">Qty</th></tr></thead>
        <tbody>{lines.map((l, k) => <tr key={k} className="border-b"><td className="py-1.5">☐</td><td>{l.title}{l.variant_title ? ` — ${l.variant_title}` : ''}</td><td>{l.sku ?? ''}</td><td>#{l.orders.join(', #')}</td><td className="text-right font-semibold">{l.quantity}</td></tr>)}</tbody></table>
      <p className="mt-3 text-right font-semibold">Total: {lines.reduce((n, l) => n + l.quantity, 0)} units</p>
    </div>
  );
}
