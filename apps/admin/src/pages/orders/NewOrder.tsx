import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { PageHeader } from '../../components/ui.tsx';
import { post } from '../../lib/api.ts';
import { draftToBody, emptyDraft, OrderForm } from './OrderForm.tsx';

export function NewOrder() {
  const nav = useNavigate();
  const [draft, setDraft] = useState(emptyDraft);
  const create = useMutation({ mutationFn: () => post<{ order: { id: string } }>('/admin/orders', draftToBody(draft)), onSuccess: (r) => nav(`/orders/${r.order.id}`) });
  return (
    <>
      <PageHeader title="New order" subtitle="Take an order by phone, chat or at the counter." back={<Link to="/orders" className="text-sm text-brand">‹ Orders</Link>} />
      <OrderForm draft={draft} setDraft={setDraft} submitLabel="Create order" onSubmit={() => create.mutate()} busy={create.isPending} error={create.error} paste />
    </>
  );
}
