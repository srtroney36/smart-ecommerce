// Edit order, from anywhere (the order page, a row's "⋯" menu, E on the order page): the New order form over the page,
// filled in with the order. Saving sends the order as it should be; the server writes only what changed and logs it
// once. Once it's packed the items and charges are locked (the form says why); the rest stays editable until the order
// is completed or cancelled. Closing with unsaved changes asks first.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ContentDialog } from '../../components/ContentDialog.tsx';
import { Button, ErrorNote, Spinner, clsx } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { label, taka } from '../../lib/format.ts';
import { draftToUpdate, orderToDraft, OrderForm, type OrderDraft } from './OrderForm.tsx';

const EditOrderCtx = createContext<(id: string) => void>(() => {});
export const useEditOrder = () => useContext(EditOrderCtx);

// What an "edited" timeline entry and the saved note call each field.
const FIELD: Record<string, string> = {
  customer_name: 'name', customer_phone: 'mobile', customer_alt_phone: 'alternative number', customer_email: 'email', shipping_address: 'address',
  shipping_area: 'area', shipping_district: 'district', customer_note: 'note', source: 'channel', billing: 'billing address', items: 'items',
  order_type: 'kind', shipping_total: 'delivery charge', discount_total: 'discount', delivery_timing: 'delivery timing', delivery_date: 'delivery day',
};
export const editedText = (fields: string[] = []) => fields.map((f) => FIELD[f] ?? label(f).toLowerCase()).join(', ');

export function EditOrderProvider({ children }: { children: ReactNode }) {
  const [id, setId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    // Longer when it asks for something to be done (a courier to update).
    const t = setTimeout(() => setToast(null), toast.includes(' too (') ? 8000 : 3500);
    return () => clearTimeout(t);
  }, [toast]);
  const open = useCallback((oid: string) => setId(oid), []);
  return (
    <EditOrderCtx.Provider value={open}>
      {children}
      {id && <EditOrderDialog id={id} onClose={() => setId(null)} onSaved={setToast} />}
      {toast && (
        <div role="status" className="fixed bottom-5 left-1/2 z-[60] -translate-x-1/2 rounded-xl bg-obsidian px-4 py-2.5 text-sm text-white shadow-xl">
          <span className="mr-1.5 text-brand-lime">✓</span>{toast}
        </div>
      )}
    </EditOrderCtx.Provider>
  );
}

type Order = Parameters<typeof orderToDraft>[0] & {
  id: string; display_id: number; stage: string; paid_total: number | string; refunded_total: number | string; total: number | string;
  parcels?: { status: string; courier: string; consignment_id: string | null }[];
};
type Detail = { order: Order; edit_locks?: { items: string | null; details: string | null; correction?: boolean } };

function EditOrderDialog({ id, onClose, onSaved }: { id: string; onClose: () => void; onSaved: (note: string) => void }) {
  const qc = useQueryClient();
  // The same query as the order page, so opening it from there is instant.
  const q = useQuery({ queryKey: ['order', id], queryFn: () => api<Detail>(`/admin/orders/${id}`) });
  const [draft, setDraft] = useState<OrderDraft | null>(null);
  const start = useRef<string>('');
  useEffect(() => {
    if (q.data && !draft) { const d = orderToDraft(q.data.order); start.current = JSON.stringify(d); setDraft(d); }
  }, [q.data, draft]);
  const dirty = !!draft && JSON.stringify(draft) !== start.current;
  const [leaving, setLeaving] = useState(false);
  const save = useMutation({
    mutationFn: () => post<Detail & { changed: string[] }>(`/admin/orders/${id}/update`, draftToUpdate(draft!)),
    onSuccess: ({ changed, ...detail }) => {
      qc.setQueryData(['order', id], detail);
      qc.invalidateQueries({ queryKey: ['order', id] });
      qc.invalidateQueries({ queryKey: ['orders'] });
      qc.invalidateQueries({ queryKey: ['processing'] });
      const o = detail.order;
      // Booked with a courier (or on its way): they have the old details.
      const booked = (o.parcels ?? []).find((p) => (p.status === 'packed' || p.status === 'shipped') && p.consignment_id);
      const where = changed.some((f) => ['shipping_address', 'shipping_area', 'shipping_district', 'customer_phone', 'customer_name', 'customer_alt_phone'].includes(f));
      onSaved(changed.length ? `#${o.display_id} saved: ${editedText(changed)}${booked && where ? ` · update it with ${label(booked.courier)} too (${booked.consignment_id})` : ''}` : `#${o.display_id}: nothing changed`);
      onClose();
    },
  });
  const close = () => { if (save.isPending) return; if (dirty) setLeaving(true); else onClose(); };
  const closeRef = useRef(close);
  closeRef.current = close;
  const saveRef = useRef(() => {});
  saveRef.current = () => { if (dirty && !save.isPending) save.mutate(); };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); closeRef.current(); }
      // ⌘/Ctrl + Enter saves.
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); saveRef.current(); }
    };
    window.addEventListener('keydown', k);
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', k); document.body.style.overflow = ''; };
  }, []);

  const o = q.data?.order;
  const locks = q.data?.edit_locks;
  const paid = o ? Number(o.paid_total) - Number(o.refunded_total) : 0;
  return (
    <ContentDialog label={o ? `Edit order #${o.display_id}` : 'Edit order'} onClose={close} maxWidth={920}>
        <header className="flex shrink-0 items-center gap-2.5 bg-[#151517] px-4 py-2.5 text-white">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/10 text-zinc-100" aria-hidden>
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M13.5 3.5l3 3L7 16H4v-3z" /><path d="M11.5 5.5l3 3" /></svg>
          </span>
          <div className="min-w-0">
            <h2 className="text-[15px] font-bold leading-tight tracking-tight">{o ? `Edit order #${o.display_id}` : 'Edit order'}</h2>
            <p className="truncate text-xs text-zinc-400">{o ? `${o.customer_name} · ${label(o.stage)} · ${taka(o.total)}` : 'Loading…'}</p>
          </div>
          {dirty && !leaving && <span className="ml-auto hidden rounded-full bg-amber-400/15 px-2.5 py-1 text-xs font-medium text-amber-300 sm:inline">Unsaved changes</span>}
          <button onClick={close} className={clsx('rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white', !(dirty && !leaving) && 'ml-auto')} aria-label="Close">✕</button>
        </header>
        {leaving && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
            <span className="mr-auto">Close without saving? Your changes to this order will be lost.</span>
            <Button size="sm" onClick={() => setLeaving(false)}>Keep editing</Button>
            <Button size="sm" variant="danger" onClick={onClose}>Discard changes</Button>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto p-3 md:p-4">
          {q.error ? <ErrorNote error={q.error} /> : !o || !draft ? <Spinner /> : locks?.details ? (
            <div className="mx-auto max-w-md py-16 text-center">
              <p className="text-base font-semibold">This order can't be edited</p>
              <p className="mt-1 text-sm text-ink-mute">{locks.details}</p>
              <Button className="mt-5" onClick={onClose}>Close</Button>
            </div>
          ) : (
            <OrderForm draft={draft} setDraft={setDraft} mode="edit" itemsLock={locks?.items} correction={!!locks?.correction} paid={paid} canSubmit={dirty}
              submitLabel={dirty ? 'Save changes' : 'No changes yet'} onSubmit={() => save.mutate()} busy={save.isPending} error={save.error} layout="split" />
          )}
        </div>
    </ContentDialog>
  );
}
