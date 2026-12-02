// New order, from anywhere: on a computer a compact window centred in the page's white area (what's ordered and who
// it's for on the left, the money and the Create button on the right; a pasted confirmation message or screenshot
// fills it); on a phone the full page. Once it's created the order is in the lists straight away, a little
// celebration plays, and you choose: open it, take another, or close. Closing with something filled in asks first.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ContentDialog } from '../../components/ContentDialog.tsx';
import { Button } from '../../components/ui.tsx';
import { post } from '../../lib/api.ts';
import { taka } from '../../lib/format.ts';
import { draftToBody, emptyDraft, OrderForm } from './OrderForm.tsx';

const NewOrderCtx = createContext<() => void>(() => {});
export const useNewOrder = () => useContext(NewOrderCtx);

export function NewOrderProvider({ children }: { children: ReactNode }) {
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const start = () => (window.matchMedia('(min-width: 768px)').matches ? setOpen(true) : nav('/orders/new'));
  return (
    <NewOrderCtx.Provider value={start}>
      {children}
      {open && <NewOrderDialog onClose={() => setOpen(false)} />}
    </NewOrderCtx.Provider>
  );
}

type Created = { id: string; display_id: number; total: number; customer_name: string };

function NewOrderDialog({ onClose }: { onClose: () => void }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [draft, setDraft] = useState(emptyDraft);
  const [done, setDone] = useState<Created | null>(null);
  const [leaving, setLeaving] = useState(false);
  const dirty = !done && JSON.stringify(draft) !== JSON.stringify(emptyDraft());
  const create = useMutation({
    mutationFn: () => post<{ order: Created }>('/admin/orders', draftToBody(draft)),
    onSuccess: (r) => {
      setDone(r.order);
      // In the lists and counts at once.
      qc.invalidateQueries({ queryKey: ['orders'] });
      qc.invalidateQueries({ queryKey: ['processing'] });
    },
  });
  const again = () => { setDraft(emptyDraft()); setDone(null); create.reset(); };
  // Closing with something filled in asks first (a pasted message is easy to lose).
  const close = () => { if (create.isPending) return; if (dirty) setLeaving(true); else onClose(); };
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); closeRef.current(); } };
    window.addEventListener('keydown', k);
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = ''; };
  }, []);

  return (
    <ContentDialog label="New order" onClose={done ? undefined : close} maxWidth={920}>
      <header className="flex shrink-0 items-center gap-2.5 bg-[#151517] px-4 py-2.5 text-white">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-lime text-base font-bold leading-none text-brand-limeFg" aria-hidden>+</span>
        <h2 className="text-[15px] font-bold tracking-tight">New order</h2>
        <span className="hidden text-xs text-zinc-400 sm:inline">· by phone, chat or at the counter</span>
        <button onClick={close} className="ml-auto rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white" aria-label="Close">✕</button>
      </header>
      {leaving && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <span className="mr-auto">Close without creating it? What you've filled in will be lost.</span>
          <Button size="sm" onClick={() => setLeaving(false)}>Keep going</Button>
          <Button size="sm" variant="danger" onClick={onClose}>Discard</Button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-3 md:p-4">
        <OrderForm draft={draft} setDraft={setDraft} submitLabel="Create order" onSubmit={() => create.mutate()} busy={create.isPending} error={create.error} layout="split" paste />
      </div>
      {done && <Success order={done} onOpen={() => { onClose(); nav(`/orders/${done.id}`); }} onAnother={again} onClose={onClose} />}
    </ContentDialog>
  );
}

// ---- the celebration ----

const COLOURS = ['#79D601', '#9BE836', '#151517', '#F5B70A', '#0EA5E9', '#EC4899', '#8B5CF6'];

function Success({ order, onOpen, onAnother, onClose }: { order: Created; onOpen: () => void; onAnother: () => void; onClose: () => void }) {
  const calm = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const bits = useMemo(() => Array.from({ length: 70 }, (_, i) => ({
    left: Math.random() * 100, delay: Math.random() * 0.6, duration: 1.8 + Math.random() * 1.6, size: 6 + Math.random() * 7,
    colour: COLOURS[i % COLOURS.length], round: Math.random() > 0.6, drift: (Math.random() - 0.5) * 160,
  })), []);
  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center overflow-hidden bg-canvas/90 backdrop-blur-sm">
      <style>{`
        @keyframes order-confetti { 0% { transform: translate3d(0,-20px,0) rotate(0deg); opacity: 1 } 100% { transform: translate3d(var(--drift),105vh,0) rotate(720deg); opacity: 0 } }
        @keyframes order-pop { 0% { transform: scale(.4); opacity: 0 } 55% { transform: scale(1.12); opacity: 1 } 100% { transform: scale(1) } }
        @keyframes order-rise { from { transform: translateY(12px); opacity: 0 } to { transform: none; opacity: 1 } }
      `}</style>
      {!calm && bits.map((b, i) => (
        <span key={i} aria-hidden className="pointer-events-none absolute top-0" style={{
          left: `${b.left}%`, width: b.size, height: b.round ? b.size : b.size * 0.45, background: b.colour, borderRadius: b.round ? 999 : 2,
          animation: `order-confetti ${b.duration}s cubic-bezier(.2,.7,.4,1) ${b.delay}s both`, ['--drift' as string]: `${b.drift}px`,
        }} />
      ))}
      <div className="relative flex max-w-md flex-col items-center px-6 text-center">
        <span className="flex h-20 w-20 items-center justify-center rounded-full bg-brand-lime text-brand-limeFg shadow-lg shadow-brand-lime/40" style={{ animation: calm ? undefined : 'order-pop .55s ease-out both' }}>
          <svg viewBox="0 0 24 24" className="h-10 w-10" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
        </span>
        <div style={{ animation: calm ? undefined : 'order-rise .5s ease-out .2s both' }}>
          <h3 className="mt-5 text-2xl font-bold tracking-tight">Order #{order.display_id} created</h3>
          <p className="mt-1 text-sm text-ink-mute">{order.customer_name} · {taka(order.total)} · it's in your orders now</p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Button variant="primary" className="h-10 px-4" onClick={onOpen}>Open order #{order.display_id}</Button>
            <Button className="h-10 px-4" onClick={onAnother}>+ Create another</Button>
            <Button variant="ghost" className="h-10 px-4" onClick={onClose}>Close</Button>
          </div>
        </div>
      </div>
    </div>
  );
}
