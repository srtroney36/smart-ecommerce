// A customer's saved addresses: which one we deliver to and which one we bill by default (often the same one).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Button, Card, ErrorNote, Field, Input, Modal, Select, Textarea, Toggle, clsx } from '../components/ui.tsx';
import { api, post } from '../lib/api.ts';

export type Address = {
  id: string; label: string | null; name: string; phone: string | null; address: string; area: string | null; district: string;
  is_default: boolean; is_default_billing: boolean;
};
export type LatestAddress = {
  name: string; phone: string; address: string; area: string | null; district: string;
  billing_same_as_shipping: boolean; billing_name: string | null; billing_phone: string | null; billing_address: string | null; billing_area: string | null; billing_district: string | null;
} | null;
type Form = { id?: string; label: string; name: string; phone: string; address: string; area: string; district: string; is_default: boolean; is_default_billing: boolean };

export function CustomerAddresses({ customerId, name, phone, addresses, latest, canWrite }: {
  customerId: string; name: string; phone: string | null; addresses: Address[]; latest: LatestAddress; canWrite: boolean;
}) {
  const qc = useQueryClient();
  const [form, setForm] = useState<Form | null>(null);
  const done = () => { setForm(null); qc.invalidateQueries({ queryKey: ['customer', customerId] }); };
  const base = `/admin/customers/${customerId}/addresses`;
  const save = useMutation({
    mutationFn: (f: Form) => post(f.id ? `${base}/${f.id}` : base, { label: f.label || null, name: f.name, phone: f.phone || null, address: f.address,
      area: f.area || null, district: f.district, is_default: f.is_default, is_default_billing: f.is_default_billing }),
    onSuccess: done,
  });
  const makeDefault = useMutation({ mutationFn: ({ id, kind }: { id: string; kind: 'shipping' | 'billing' }) => post(`${base}/${id}/default`, { for: kind }), onSuccess: done });
  const remove = useMutation({ mutationFn: (id: string) => api(`${base}/${id}`, { method: 'DELETE' }), onSuccess: done });
  // Customers from before the address book existed: keep their last order's address(es) in one click.
  const fromLatest = useMutation({
    mutationFn: async () => {
      const l = latest!;
      const billedElsewhere = !l.billing_same_as_shipping && l.billing_address && l.billing_district;
      await post(base, { name: l.name, phone: l.phone, address: l.address, area: l.area, district: l.district, is_default: true, is_default_billing: !billedElsewhere });
      if (billedElsewhere) await post(base, { label: 'Billing', name: l.billing_name || l.name, phone: l.billing_phone || l.phone, address: l.billing_address, area: l.billing_area, district: l.billing_district, is_default: false, is_default_billing: true });
    },
    onSuccess: done,
  });
  const blank = (): Form => ({ label: '', name, phone: phone ?? '', address: '', area: '', district: '', is_default: !addresses.length, is_default_billing: !addresses.length });

  return (
    <Card title="Addresses" actions={canWrite && <Button size="sm" onClick={() => { save.reset(); setForm(blank()); }}>+ Add</Button>}>
      {!addresses.length ? (
        <div className="space-y-2 text-sm text-ink-mute">
          <p>No saved addresses yet. New orders save theirs automatically.</p>
          {latest && canWrite && (
            <Button size="sm" loading={fromLatest.isPending} onClick={() => fromLatest.mutate()}>Save from latest order</Button>
          )}
          <ErrorNote error={fromLatest.error} />
        </div>
      ) : (
        <ul className="space-y-2.5">
          {addresses.map((a) => (
            <li key={a.id} className={clsx('rounded-lg border p-3 text-sm', a.is_default || a.is_default_billing ? 'border-line bg-white' : 'border-dashed border-line bg-slate-50/50')}>
              <div className="flex flex-wrap items-center gap-1.5">
                {a.is_default && <span className="rounded-md bg-sky-50 px-1.5 py-0.5 text-[11px] font-semibold text-sky-800">Delivery</span>}
                {a.is_default_billing && <span className="rounded-md bg-purple-50 px-1.5 py-0.5 text-[11px] font-semibold text-purple-700">Billing</span>}
                {a.label && <span className="text-xs text-ink-mute">{a.label}</span>}
              </div>
              <div className="mt-1.5 font-medium text-ink">{a.name}{a.phone && <span className="font-normal text-ink-mute"> · {a.phone}</span>}</div>
              <div className="text-ink-soft">{a.address}{a.area ? `, ${a.area}` : ''}, <b>{a.district}</b></div>
              {canWrite && (
                <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                  {!a.is_default && <button className="font-medium text-brand hover:underline" onClick={() => makeDefault.mutate({ id: a.id, kind: 'shipping' })}>Deliver here</button>}
                  {!a.is_default_billing && <button className="font-medium text-brand hover:underline" onClick={() => makeDefault.mutate({ id: a.id, kind: 'billing' })}>Bill here</button>}
                  <button className="text-ink-mute hover:text-ink" onClick={() => { save.reset(); setForm({ id: a.id, label: a.label ?? '', name: a.name, phone: a.phone ?? '', address: a.address, area: a.area ?? '', district: a.district, is_default: a.is_default, is_default_billing: a.is_default_billing }); }}>Edit</button>
                  <button className="text-ink-mute hover:text-red-600" onClick={() => confirm('Remove this address?') && remove.mutate(a.id)}>Remove</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <ErrorNote error={makeDefault.error ?? remove.error} />
      {form && <AddressModal form={form} setForm={setForm} onSave={() => save.mutate(form)} busy={save.isPending} error={save.error} />}
    </Card>
  );
}

function AddressModal({ form: f, setForm, onSave, busy, error }: { form: Form; setForm: (f: Form | null) => void; onSave: () => void; busy: boolean; error: unknown }) {
  const districts = useQuery({ queryKey: ['districts'], queryFn: () => api<{ districts: string[] }>('/store/districts'), staleTime: Infinity });
  const set = (p: Partial<Form>) => setForm({ ...f, ...p });
  return (
    <Modal open onClose={() => setForm(null)} title={f.id ? 'Edit address' : 'Add address'}
      footer={<><Button onClick={() => setForm(null)}>Cancel</Button><Button variant="primary" loading={busy} disabled={f.address.trim().length < 3 || !f.district || !f.name.trim()} onClick={onSave}>Save</Button></>}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name"><Input value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="Person or company" /></Field>
        <Field label="Mobile"><Input value={f.phone} onChange={(e) => set({ phone: e.target.value })} placeholder="01XXXXXXXXX" /></Field>
        <Field label="Address" className="sm:col-span-2"><Textarea className="min-h-[60px]" value={f.address} onChange={(e) => set({ address: e.target.value })} /></Field>
        <Field label="Area / thana"><Input value={f.area} onChange={(e) => set({ area: e.target.value })} /></Field>
        <Field label="District"><Select value={f.district} onChange={(e) => set({ district: e.target.value })}><option value="">Choose…</option>{districts.data?.districts.map((x) => <option key={x}>{x}</option>)}</Select></Field>
        <Field label="Label" hint="Optional: Home, Office, Shop…" className="sm:col-span-2"><Input value={f.label} onChange={(e) => set({ label: e.target.value })} /></Field>
        <div className="space-y-2 border-t border-line pt-3 sm:col-span-2">
          <Toggle checked={f.is_default} onChange={(v) => set({ is_default: v })} label="Default delivery address" />
          <Toggle checked={f.is_default_billing} onChange={(v) => set({ is_default_billing: v })} label="Default billing address" />
        </div>
      </div>
      <div className="mt-3"><ErrorNote error={error} /></div>
    </Modal>
  );
}
