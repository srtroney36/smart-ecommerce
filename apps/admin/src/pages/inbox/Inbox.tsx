// The unified inbox: Messenger, Instagram, WhatsApp and the website chat in one list. The thread shows what the AI
// sent and what it drafted for a person; the side panel shows what the AI understood (stage, interest, what they
// want, the order details collected) and turns the chat into an order.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ProductPicker, type PickedVariant } from '../../components/ProductPicker.tsx';
import { Channel, ChatStage } from '../../components/status.tsx';
import { Badge, Button, clsx, Empty, ErrorNote, Input, Modal, Select, Spinner, Textarea, Toggle } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { ago, dateTime, label, taka } from '../../lib/format.ts';
import { draftToBody, emptyDraft, OrderForm, type OrderDraft } from '../orders/OrderForm.tsx';

type ConvRow = { id: string; channel: string; name: string; username: string | null; avatar_url: string | null; phone: string | null; unread_count: number; last_message_at: string | null;
  last_message_preview: string; stage: string; needs_human: boolean; handoff_reason: string | null; ai_paused: boolean; draft_reason: string | null; reply_window_ends_at: string | null };
type Msg = { id: number; direction: 'in' | 'out'; author: string; text: string; attachments: { type: string; url: string }[]; payload: { images?: string[]; cards?: { handle: string; title: string; price: number | null; image_url: string | null }[]; chips?: string[] } | null;
  ai_meta: { flags?: string[]; draft?: string; edited?: boolean } | null; delivery: string; error: string | null; created_at: string; staff_name: string | null };
type Draft = { id: string; status: string; reason: string; error: string | null; reply: { messages: string[]; cards: { handle: string; title: string }[]; chips: string[]; images: string[]; order?: { name: string; phone: string; address: string; district: string; items: { variant_id: string; quantity: number }[] } | null }; created_at: string; expires_at: string | null };
type Thread = {
  conversation: ConvRow & { status: string; ai_paused_reason: string | null; interest_score: number; substage: string; summary: string; preferences: string; objections: string; ai_owner_note: string;
    staff_notes: string; collected_order: { name?: string; phone?: string; address?: string; area?: string; district?: string; items?: { variant_id: string; quantity: number }[] }; customer_id: string | null; referral: Record<string, string> | null };
  messages: Msg[]; drafts: Draft[]; customer: { id: string; name: string; phone: string; tags: string[]; notes: string; is_blocked: boolean } | null;
  orders: { id: string; display_id: number; status: string; total: number; placed_at: string; created_via: string }[];
  interested_product: { id: string; title: string; handle: string; thumbnail: string | null } | null;
  delivery_record: { orders: number; delivered: number; returned: number; success_rate: number | null } | null;
};

const VIEWS = [
  { value: 'needs_you', label: 'Needs you' }, { value: 'drafts', label: 'AI drafts' }, { value: 'all', label: 'All open' },
  { value: 'unread', label: 'Unread' }, { value: 'ai_paused', label: 'AI paused' }, { value: 'closed', label: 'Closed' },
] as const;

export function Inbox() {
  const { id } = useParams();
  const nav = useNavigate();
  const [view, setView] = useState<string>('all');
  const [channel, setChannel] = useState('');
  const [q, setQ] = useState('');
  const counts = useQuery({ queryKey: ['inbox-counts'], queryFn: () => api<Record<string, number>>('/admin/inbox/counts') });
  const list = useQuery({ queryKey: ['inbox', view, channel, q], queryFn: () => api<{ conversations: ConvRow[] }>('/admin/inbox/conversations', { query: { view, channel, q, limit: 100 } }) });
  return (
    <div className="flex h-[calc(100vh-0px)] max-md:h-[calc(100vh-56px)]">
      <div className={clsx('flex w-full flex-col border-r border-line bg-white md:w-80 md:shrink-0', id && 'max-md:hidden')}>
        <div className="space-y-2 border-b border-line p-3">
          <div className="flex items-center justify-between"><h1 className="font-semibold">Inbox</h1><Link to="/ai" className="text-xs text-brand">AI settings ›</Link></div>
          <Input placeholder="Search name, phone, message…" value={q} onChange={(e) => setQ(e.target.value)} />
          <div className="flex flex-wrap gap-1">
            {VIEWS.map((v) => {
              const n = counts.data?.[v.value === 'all' ? 'open' : v.value];
              const active = view === v.value;
              return (
                <button key={v.value} onClick={() => setView(v.value)}
                  className={clsx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs transition',
                    active ? 'bg-obsidian font-medium text-obsidian-fg' : 'bg-slate-100 text-ink-soft hover:bg-slate-200')}>
                  {v.label}
                  {!!n && <span className={clsx('rounded-full px-1.5 text-[10px] font-bold leading-4 tabular-nums', active ? 'bg-brand-lime text-brand-limeFg' : 'bg-white text-ink-soft')}>{n}</span>}
                </button>
              );
            })}
          </div>
          <Select value={channel} onChange={(e) => setChannel(e.target.value)} className="py-1.5 text-xs">
            <option value="">Every channel</option><option value="messenger">Messenger</option><option value="instagram">Instagram</option><option value="whatsapp">WhatsApp</option><option value="web">Website chat</option>
          </Select>
        </div>
        <div className="flex-1 overflow-y-auto">
          {list.isLoading ? <Spinner /> : !list.data?.conversations.length ? <Empty title="No conversations here" /> : list.data.conversations.map((c) => (
            <button key={c.id} onClick={() => nav(`/inbox/${c.id}`)} className={clsx('flex w-full gap-3 border-b border-line px-3 py-2.5 text-left transition-colors', c.id === id ? 'bg-brand-soft ring-1 ring-inset ring-brand-lime/60' : 'hover:bg-slate-50')}>
              <Avatar c={c} />
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2"><span className={clsx('truncate text-sm', c.unread_count ? 'font-semibold' : 'font-medium')}>{c.name || c.phone || 'Customer'}</span>
                  <span className="shrink-0 text-[11px] text-ink-mute">{ago(c.last_message_at).replace(' ago', '')}</span></span>
                <span className="block truncate text-xs text-ink-mute">{c.last_message_preview}</span>
                <span className="mt-1 flex flex-wrap items-center gap-1">
                  <Channel c={c.channel} />
                  {c.needs_human && <Badge tone="red">Needs you</Badge>}
                  {c.draft_reason && <Badge tone="brand">✦ {c.draft_reason === 'handoff' ? 'hand-off' : c.draft_reason === 'failed' ? 'AI failed' : 'draft'}</Badge>}
                  {c.ai_paused && <Badge tone="grey">AI paused</Badge>}
                  {c.unread_count > 0 && <Badge tone="blue">{c.unread_count}</Badge>}
                </span>
              </span>
            </button>
          ))}
        </div>
      </div>
      {id ? <ThreadView key={id} id={id} /> : <div className="hidden flex-1 items-center justify-center text-ink-mute md:flex">Pick a conversation</div>}
    </div>
  );
}

const Avatar = ({ c }: { c: { avatar_url: string | null; name: string } }) => c.avatar_url
  ? <img src={c.avatar_url} alt="" className="h-9 w-9 shrink-0 rounded-full object-cover" />
  : <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-slate-200 text-sm font-medium text-ink-soft">{(c.name || '?').slice(0, 1).toUpperCase()}</span>;

function useCountdown(until: string | null) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);
  if (!until) return null;
  const ms = new Date(until).getTime() - Date.now();
  if (ms <= 0) return 'closed';
  const h = Math.floor(ms / 3600_000);
  return h >= 1 ? `${h}h left` : `${Math.max(1, Math.floor(ms / 60_000))}m left`;
}

function ThreadView({ id }: { id: string }) {
  const qc = useQueryClient();
  const nav = useNavigate();
  const can = useCan();
  const t = useQuery({ queryKey: ['conversation', id], queryFn: () => api<Thread>(`/admin/inbox/conversations/${id}`) });
  const [text, setText] = useState('');
  const [cards, setCards] = useState<PickedVariant[]>([]);
  const [orderOpen, setOrderOpen] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['conversation', id] }); qc.invalidateQueries({ queryKey: ['inbox'] }); qc.invalidateQueries({ queryKey: ['inbox-counts'] }); };
  const mark = useMutation({ mutationFn: () => post(`/admin/inbox/conversations/${id}/read`) });
  useEffect(() => { if (t.data?.conversation.unread_count) mark.mutate(); }, [t.data?.conversation.unread_count]);
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'end' }); }, [t.data?.messages.length, t.data?.drafts.length]);
  const send = useMutation({
    mutationFn: () => post(`/admin/inbox/conversations/${id}/messages`, { text, product_handles: [...new Set(cards.map((c) => c.handle))] }),
    onSuccess: () => { setText(''); setCards([]); refresh(); },
  });
  const patch = useMutation({ mutationFn: (b: Record<string, unknown>) => post(`/admin/inbox/conversations/${id}`, b), onSuccess: refresh });
  const askAi = useMutation({ mutationFn: () => post(`/admin/inbox/conversations/${id}/draft`), onSuccess: refresh });
  const countdown = useCountdown(t.data?.conversation.reply_window_ends_at ?? null);
  if (!t.data) return <div className="flex-1"><Spinner /></div>;
  const { conversation: c, messages, drafts } = t.data;
  const closed = countdown === 'closed';
  return (
    <>
      <div className="flex min-w-0 flex-1 flex-col bg-slate-50">
        <header className="flex flex-wrap items-center gap-3 border-b border-line bg-white px-4 py-2.5">
          <button className="md:hidden" onClick={() => nav('/inbox')} aria-label="Back">‹</button>
          <Avatar c={c} />
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium">{c.name || 'Customer'}{c.username && <span className="text-ink-mute"> @{c.username}</span>}</div>
            <div className="flex flex-wrap items-center gap-2 text-xs"><Channel c={c.channel} />{c.phone && <span>{c.phone}</span>}
              {countdown && <span className={closed ? 'text-red-600' : 'text-ink-mute'}>{closed ? 'Reply window closed (24h)' : `reply window: ${countdown}`}</span>}</div>
          </div>
          {can('inbox:write') && <>
            <Toggle checked={!c.ai_paused} onChange={(v) => patch.mutate({ ai_paused: !v })} label={<span className="text-xs">AI {c.ai_paused ? `paused${c.ai_paused_reason ? ` (${label(c.ai_paused_reason)})` : ''}` : 'on'}</span>} />
            <Button size="sm" onClick={() => patch.mutate({ status: c.status === 'open' ? 'closed' : 'open' })}>{c.status === 'open' ? 'Close' : 'Reopen'}</Button>
          </>}
        </header>
        <div className="flex-1 space-y-2 overflow-y-auto p-4">
          {messages.map((m) => <Bubble key={m.id} m={m} />)}
          {drafts.map((d) => <DraftCard key={d.id} d={d} onDone={refresh} />)}
          <div ref={bottom} />
        </div>
        {can('inbox:write') && (
          <div className="border-t border-line bg-white p-3">
            {cards.length > 0 && <div className="mb-2 flex flex-wrap gap-1">{cards.map((p, i) => <Badge key={i} tone="brand">{p.title}<button onClick={() => setCards(cards.filter((_, j) => j !== i))}>✕</button></Badge>)}</div>}
            <div className="flex items-end gap-2">
              <Textarea className="min-h-[44px] flex-1" rows={2} placeholder={closed ? 'Meta allows replies only within 24 hours of the customer\'s last message' : 'Write a reply… (Enter to send, Shift+Enter for a new line)'}
                value={text} disabled={closed} onChange={(e) => setText(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && (text.trim() || cards.length)) { e.preventDefault(); send.mutate(); } }} />
              <Button variant="primary" loading={send.isPending} disabled={closed || (!text.trim() && !cards.length)} onClick={() => send.mutate()}>Send</Button>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <div className="w-72"><ProductPicker placeholder="Attach a product card…" onPick={(p) => setCards([...cards, p])} /></div>
              <Button size="sm" variant="ghost" loading={askAi.isPending} onClick={() => askAi.mutate()}>✦ Ask the AI for a draft</Button>
              <span className="text-xs text-ink-mute">Replying pauses the AI for this chat.</span>
            </div>
            <ErrorNote error={send.error ?? askAi.error} />
          </div>
        )}
      </div>
      <SidePanel t={t.data} onOrder={() => setOrderOpen(true)} onPatch={(b) => patch.mutate(b)} />
      <CreateOrderModal open={orderOpen} onClose={() => setOrderOpen(false)} t={t.data} onDone={() => { setOrderOpen(false); refresh(); }} />
    </>
  );
}

function Bubble({ m }: { m: Msg }) {
  const mine = m.direction === 'out';
  const who = m.author === 'ai' ? '✦ AI' : m.author === 'staff' ? m.staff_name ?? 'Staff' : m.author === 'system' ? 'Auto-reply' : null;
  return (
    <div className={clsx('flex', mine ? 'justify-end' : 'justify-start')}>
      <div className={clsx('max-w-[78%] space-y-1')}>
        {(m.text || m.attachments.length) && (
          <div className={clsx('whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm shadow-sm', mine ? (m.author === 'ai' ? 'border border-brand-border bg-brand-soft text-ink' : 'bg-obsidian text-white') : 'border border-line/70 bg-white')}>
            {m.attachments.map((a, i) => a.type === 'image' ? <a key={i} href={a.url} target="_blank" rel="noreferrer"><img src={a.url} alt="" className="mb-1 max-h-52 rounded-lg" /></a> : <div key={i}>[{a.type}]</div>)}
            {m.text}
          </div>
        )}
        {m.payload?.images?.map((u) => <img key={u} src={u} alt="" className="ml-auto max-h-40 rounded-lg" />)}
        {!!m.payload?.cards?.length && <div className="flex gap-2 overflow-x-auto">{m.payload.cards.map((c) => (
          <div key={c.handle} className="w-32 shrink-0 overflow-hidden rounded-lg border border-line bg-white text-xs">{c.image_url && <img src={c.image_url} alt="" className="h-20 w-full object-cover" />}<div className="p-1.5"><div className="truncate font-medium">{c.title}</div>{c.price !== null && <div>{taka(c.price)}</div>}</div></div>
        ))}</div>}
        {!!m.payload?.chips?.length && <div className="flex flex-wrap justify-end gap-1">{m.payload.chips.map((c) => <span key={c} className="rounded-full border border-brand-border bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand-dark">{c}</span>)}</div>}
        <div className={clsx('text-[11px] text-ink-mute', mine && 'text-right')}>
          {who && <span className="font-medium">{who} · </span>}{dateTime(m.created_at)}
          {m.delivery === 'failed' && <span className="text-red-600"> · not delivered: {m.error}</span>}
          {m.ai_meta?.flags?.filter((f) => f !== 'merged_bubbles').map((f) => <span key={f} className="ml-1 text-amber-700">⚠ {f}</span>)}
        </div>
      </div>
    </div>
  );
}

function DraftCard({ d, onDone }: { d: Draft; onDone: () => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(d.reply.messages.join('\n\n'));
  const send = useMutation({ mutationFn: () => post(`/admin/inbox/drafts/${d.id}/send`, editing ? { messages: text.split(/\n{2,}/).map((s) => s.trim()).filter(Boolean) } : {}), onSuccess: onDone });
  const discard = useMutation({ mutationFn: () => post(`/admin/inbox/drafts/${d.id}/discard`), onSuccess: onDone });
  const why = { suggest: 'The AI suggests this reply', handoff: 'The AI handed this chat to you. Ready-to-send words:', price_check: 'Held for you: the reply mentions a price the AI did not verify', failed: 'The AI could not answer' }[d.reason] ?? 'Draft';
  return (
    <div className="ml-auto max-w-[85%] rounded-xl border border-brand-lime/70 bg-[#FBFDF7] p-3 text-sm shadow-sm">
      <div className="mb-1 text-xs font-semibold text-brand-dark">✦ {why}</div>
      {d.status === 'failed' ? <p className="text-red-700">{d.error}</p> : editing
        ? <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} />
        : <div className="space-y-1 whitespace-pre-wrap">{d.reply.messages.map((m, i) => <p key={i}>{m}</p>)}</div>}
      {!!d.reply.cards?.length && <div className="mt-1 text-xs text-ink-mute">+ cards: {d.reply.cards.map((c) => c.title).join(', ')}</div>}
      {!!d.reply.chips?.length && <div className="mt-1 text-xs text-ink-mute">+ quick replies: {d.reply.chips.join(' · ')}</div>}
      {d.reply.order && <div className="mt-1 rounded bg-brand-soft p-1.5 text-xs text-brand-dark">Sending this also places the order the customer agreed to ({d.reply.order.items.length} item(s) to {d.reply.order.district}).</div>}
      <div className="mt-2 flex gap-2">
        {d.status !== 'failed' && <Button size="sm" variant="primary" loading={send.isPending} onClick={() => send.mutate()}>{editing ? 'Send edited' : 'Send'}</Button>}
        {d.status !== 'failed' && <Button size="sm" onClick={() => setEditing(!editing)}>{editing ? 'Undo edit' : 'Edit'}</Button>}
        <Button size="sm" variant="ghost" loading={discard.isPending} onClick={() => discard.mutate()}>Discard</Button>
      </div>
      <ErrorNote error={send.error} />
    </div>
  );
}

function SidePanel({ t, onOrder, onPatch }: { t: Thread; onOrder: () => void; onPatch: (b: Record<string, unknown>) => void }) {
  const c = t.conversation;
  const can = useCan();
  const [notes, setNotes] = useState(c.staff_notes);
  const co = c.collected_order ?? {};
  return (
    <aside className="hidden w-80 shrink-0 space-y-4 overflow-y-auto border-l border-line bg-white p-4 text-sm xl:block">
      {c.needs_human && (
        <div className="rounded-lg bg-red-50 p-3 text-red-800">
          <div className="font-medium">Needs you{c.handoff_reason ? `: ${c.handoff_reason}` : ''}</div>
          {c.ai_owner_note && <p className="mt-1 whitespace-pre-wrap text-xs">{c.ai_owner_note}</p>}
          {can('inbox:write') && <button className="mt-2 text-xs underline" onClick={() => onPatch({ needs_human: false })}>Mark handled</button>}
        </div>
      )}
      <section className="space-y-1.5">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-mute">What the AI understood</h4>
        <div className="flex items-center gap-2"><ChatStage s={c.stage} />{c.substage && <span className="text-xs text-ink-mute">{label(c.substage)}</span>}</div>
        <div className="flex items-center gap-2"><div className="h-1.5 flex-1 rounded bg-slate-100"><div className="h-1.5 rounded bg-brand-lime" style={{ width: `${c.interest_score}%` }} /></div><span className="text-xs tabular-nums">{c.interest_score}</span></div>
        {c.summary && <p>{c.summary}</p>}
        {c.preferences && <p className="text-ink-soft"><b>Wants:</b> {c.preferences}</p>}
        {c.objections && <p className="text-ink-soft"><b>Concerns:</b> {c.objections}</p>}
        {t.interested_product && <Link to={`/products/${t.interested_product.id}`} className="flex items-center gap-2 rounded-lg border border-line p-1.5 text-xs hover:bg-slate-50">
          {t.interested_product.thumbnail && <img src={t.interested_product.thumbnail} alt="" className="h-8 w-8 rounded object-cover" />}{t.interested_product.title}</Link>}
        {c.referral && <p className="text-xs text-ink-mute">Came from: {c.referral.kind} {c.referral.ref}</p>}
      </section>
      <section className="space-y-1.5">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-mute">Order details collected</h4>
        {co.name || co.phone || co.address ? <div className="space-y-0.5"><div>{co.name}</div><div>{co.phone}</div><div className="text-ink-soft">{[co.address, co.area, co.district].filter(Boolean).join(', ')}</div>
          {co.items?.length ? <div className="text-xs text-ink-mute">{co.items.length} item(s) chosen</div> : null}</div> : <p className="text-ink-mute">Nothing yet.</p>}
        {can('orders:write') && <Button size="sm" variant="primary" className="w-full" onClick={onOrder}>Create order from this chat</Button>}
      </section>
      <section className="space-y-1.5">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-mute">Customer</h4>
        {t.customer ? <Link to={`/customers/${t.customer.id}`} className="text-brand">{t.customer.name || t.customer.phone} ›</Link> : <p className="text-ink-mute">Not linked yet (links when they give a phone number).</p>}
        {t.delivery_record && t.delivery_record.orders > 0 && <p className="text-xs">{t.delivery_record.orders} orders · {t.delivery_record.delivered} delivered · {t.delivery_record.returned} returned
          {t.delivery_record.success_rate !== null && <b className={t.delivery_record.success_rate < 70 ? ' text-red-600' : ' text-emerald-700'}> ({t.delivery_record.success_rate}%)</b>}</p>}
        {t.orders.map((o) => <Link key={o.id} to={`/orders/${o.id}`} className="flex justify-between rounded-md px-1 py-0.5 text-xs hover:bg-slate-50"><span>#{o.display_id} · {o.status}{o.created_via === 'ai' ? ' · ✦' : ''}</span><span>{taka(o.total)}</span></Link>)}
      </section>
      <section className="space-y-1.5">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-ink-mute">Team notes</h4>
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== c.staff_notes && onPatch({ staff_notes: notes })} placeholder="Only the team sees this" />
      </section>
    </aside>
  );
}

function CreateOrderModal({ open, onClose, t, onDone }: { open: boolean; onClose: () => void; t: Thread; onDone: () => void }) {
  const co = t.conversation.collected_order ?? {};
  const variantIds = useMemo(() => (co.items ?? []).map((i) => i.variant_id), [JSON.stringify(co.items)]);
  const products = useQuery({ queryKey: ['co-variants', variantIds.join()], enabled: open && variantIds.length > 0,
    queryFn: async () => (await api<{ variants: { id: string; product_title: string; title: string; price: number; available: number }[] }>('/admin/inventory', { query: { limit: 500 } })).variants.filter((v) => variantIds.includes(v.id)) });
  const [draft, setDraft] = useState<OrderDraft | null>(null);
  useEffect(() => {
    if (!open || draft || (variantIds.length && !products.data)) return;
    const d = emptyDraft();
    d.customer = { name: co.name || t.conversation.name || '', phone: co.phone || t.conversation.phone || '' };
    d.shipping = { address: co.address ?? '', area: co.area ?? '', district: co.district ?? '' };
    d.items = (co.items ?? []).map((i) => { const v = products.data?.find((x) => x.id === i.variant_id); return v ? { variant_id: v.id, title: v.product_title, variant_title: v.title === 'Default' ? null : v.title, quantity: i.quantity, unit_price: v.price, available: v.available } : null; })
      .filter((x): x is NonNullable<typeof x> => !!x);
    setDraft(d);
  }, [open, products.data]);
  useEffect(() => { if (!open) setDraft(null); }, [open]);
  const create = useMutation({ mutationFn: () => post(`/admin/inbox/conversations/${t.conversation.id}/order`, draftToBody(draft!)), onSuccess: onDone });
  return (
    <Modal open={open} onClose={onClose} wide title="Create order from chat">
      {!draft ? <Spinner /> : <OrderForm draft={draft} setDraft={setDraft} submitLabel="Create order" hideSource onSubmit={() => create.mutate()} busy={create.isPending} error={create.error} />}
    </Modal>
  );
}
