// The AI sales agent: how much it may do alone, what it knows about the shop, where it talks, a test chat, usage.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Badge, Button, Card, clsx, ErrorNote, Field, Input, PageHeader, Spinner, Table, Tabs, Td, Textarea, Toggle } from '../../components/ui.tsx';
import { api, post } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { dateTime, num, taka } from '../../lib/format.ts';

type Ai = { replies: string; orders: string; assistant_name: string; assistant_role: string; what_we_sell: string; language: string; tone: string; rules: string;
  faqs: { q: string; a: string }[]; delivery_policy: string; payment_policy: string; return_policy: string; banned_words: string[]; burst_pause_ms: number;
  per_chat_daily_limit: number; daily_limit: number; alert_after_minutes: number };
type Channels = { messenger: { enabled: boolean; page_id: string }; instagram: { enabled: boolean; account_id: string }; whatsapp: { enabled: boolean }; web: { enabled: boolean; greeting: string; away_message: string; color: string } };

const REPLY_MODES = [
  { v: 'off', t: 'Off', d: 'The AI stays silent. Your team answers every message.' },
  { v: 'suggest', t: 'Suggest', d: 'The AI writes a draft; a person sends, edits or discards it. Best to start with.' },
  { v: 'automatic', t: 'Automatic', d: 'The AI answers on its own. A reply with an unverified price still waits for a person.' },
];
const ORDER_MODES = [
  { v: 'off', t: 'Off', d: 'A customer ready to order is flagged for a person.' },
  { v: 'suggest', t: 'Suggest', d: 'The AI drafts the order; a person approves it in Orders.' },
  { v: 'act_tell', t: 'Act & tell', d: 'The AI places the order and tells you on Telegram.' },
  { v: 'automatic', t: 'Automatic', d: 'The AI places the order quietly; only problems are raised.' },
];

export function AiPage() {
  const [tab, setTab] = useState<'setup' | 'knowledge' | 'channels' | 'test' | 'usage'>('setup');
  const status = useQuery({ queryKey: ['ai-status'], queryFn: () => api<{ configured: boolean; provider: string; model: string | null; fallback: boolean; last_24h: { runs: number; failed: number; tokens: number } }>('/admin/ai/status') });
  return (
    <>
      <PageHeader title="AI sales agent" subtitle="Answers customers on Messenger, Instagram, WhatsApp and the website chat, in your shop's voice, using your live products and stock."
        actions={status.data && (status.data.configured
          ? <Badge tone="green">Connected · {status.data.provider} · {status.data.model ?? 'default model'}</Badge>
          : <Badge tone="red">Not connected: set AI_API_KEY on the server</Badge>)} />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: 'setup', label: 'Modes' }, { value: 'knowledge', label: 'Voice & knowledge' }, { value: 'channels', label: 'Channels' }, { value: 'test', label: 'Try it' }, { value: 'usage', label: 'Usage' }]} />
      <div className="mt-4">
        {tab === 'setup' && <Modes />}
        {tab === 'knowledge' && <Knowledge />}
        {tab === 'channels' && <ChannelsTab />}
        {tab === 'test' && <Simulator />}
        {tab === 'usage' && <Usage />}
      </div>
    </>
  );
}

function useAi() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['settings', 'ai'], queryFn: () => api<{ ai: Ai }>('/admin/settings/ai') });
  const save = useMutation({ mutationFn: (patch: Partial<Ai>) => post<{ ai: Ai }>('/admin/settings/ai', patch), onSuccess: (r) => qc.setQueryData(['settings', 'ai'], r) });
  return { ai: q.data?.ai, save };
}

function ModeCards({ value, options, onChange, disabled }: { value: string; options: typeof REPLY_MODES; onChange: (v: string) => void; disabled: boolean }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
      {options.map((o) => (
        <button key={o.v} disabled={disabled} onClick={() => onChange(o.v)} className={clsx('rounded-xl border-2 p-3 text-left transition', value === o.v ? 'border-brand-lime bg-brand-soft' : 'border-line bg-white hover:border-slate-300')}>
          <div className="font-medium">{o.t}</div><div className="mt-0.5 text-xs text-ink-mute">{o.d}</div>
        </button>
      ))}
    </div>
  );
}

function Modes() {
  const { ai, save } = useAi();
  const can = useCan();
  if (!ai) return <Spinner />;
  const w = can('ai:write');
  return (
    <div className="space-y-4">
      <Card title="Replies: how much the AI may say on its own"><ModeCards value={ai.replies} options={REPLY_MODES} onChange={(v) => save.mutate({ replies: v })} disabled={!w} /></Card>
      <Card title="Orders: what the AI does when a customer is ready to buy"><ModeCards value={ai.orders} options={ORDER_MODES} onChange={(v) => save.mutate({ orders: v })} disabled={!w} /></Card>
      <Card title="Limits & alerts">
        <LimitsForm ai={ai} onSave={(p) => save.mutate(p)} disabled={!w} />
      </Card>
      <ErrorNote error={save.error} />
      <p className="text-xs text-ink-mute">Always true, whatever the mode: the AI never confirms a payment it can't see; anything about money sent, complaints, returns, or a request for a person goes straight to your team and pauses the AI for that chat.</p>
    </div>
  );
}

function LimitsForm({ ai, onSave, disabled }: { ai: Ai; onSave: (p: Partial<Ai>) => void; disabled: boolean }) {
  const [f, setF] = useState({ burst: ai.burst_pause_ms / 1000, chat: ai.per_chat_daily_limit, day: ai.daily_limit, alert: ai.alert_after_minutes });
  return (
    <div className="grid gap-3 sm:grid-cols-4">
      <Field label="Wait before answering (s)" hint="So a burst of messages gets one reply"><Input type="number" min={0} max={20} step={0.5} value={f.burst} onChange={(e) => setF({ ...f, burst: Number(e.target.value) })} /></Field>
      <Field label="Replies per chat per day"><Input type="number" min={1} value={f.chat} onChange={(e) => setF({ ...f, chat: Number(e.target.value) })} /></Field>
      <Field label="Replies per day, whole shop"><Input type="number" min={1} value={f.day} onChange={(e) => setF({ ...f, day: Number(e.target.value) })} /></Field>
      <Field label="Alert if a draft waits (min)" hint="0 = never"><Input type="number" min={0} value={f.alert} onChange={(e) => setF({ ...f, alert: Number(e.target.value) })} /></Field>
      <div className="sm:col-span-4"><Button disabled={disabled} onClick={() => onSave({ burst_pause_ms: Math.round(f.burst * 1000), per_chat_daily_limit: f.chat, daily_limit: f.day, alert_after_minutes: f.alert })}>Save limits</Button></div>
    </div>
  );
}

function Knowledge() {
  const { ai, save } = useAi();
  const [f, setF] = useState<Ai | null>(null);
  const can = useCan();
  useEffect(() => { if (ai && !f) setF(ai); }, [ai]);
  if (!f) return <Spinner />;
  const set = (p: Partial<Ai>) => setF({ ...f, ...p });
  return (
    <div className="space-y-4">
      <Card title="Who the AI is">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><Input value={f.assistant_name} onChange={(e) => set({ assistant_name: e.target.value })} /></Field>
          <Field label="Role" hint='e.g. "the sales assistant" or "the shop owner"'><Input value={f.assistant_role} onChange={(e) => set({ assistant_role: e.target.value })} /></Field>
          <Field label="What we sell" className="sm:col-span-2"><Input value={f.what_we_sell} onChange={(e) => set({ what_we_sell: e.target.value })} placeholder="Handmade home decor: vases, lamps, wall hangings" /></Field>
          <Field label="Language"><select className="w-full rounded-lg border border-line px-3 py-2 text-sm" value={f.language} onChange={(e) => set({ language: e.target.value })}>
            <option value="auto">Match the customer (Banglish → Bangla script)</option><option value="bn">Always Bangla</option><option value="en">Always English</option></select></Field>
          <Field label="Tone"><Input value={f.tone} onChange={(e) => set({ tone: e.target.value })} /></Field>
        </div>
      </Card>
      <Card title="The shop's own rules" actions={<span className="text-xs text-ink-mute">Plain words. These win over the AI's general rules.</span>}>
        <Textarea rows={8} value={f.rules} onChange={(e) => set({ rules: e.target.value })} placeholder={'Never give a discount.\nFor bulk orders of more than 5 pieces, hand over to the owner.\nCustomers may open the parcel before paying.'} />
      </Card>
      <Card title="Policies">
        <div className="grid gap-3 lg:grid-cols-3">
          <Field label="Delivery"><Textarea value={f.delivery_policy} onChange={(e) => set({ delivery_policy: e.target.value })} placeholder="Inside Dhaka 1-2 days, outside 2-4 days." /></Field>
          <Field label="Payment"><Textarea value={f.payment_policy} onChange={(e) => set({ payment_policy: e.target.value })} placeholder="Cash on delivery. For advance, bKash 01XXXXXXXXX (personal)." /></Field>
          <Field label="Returns & exchanges"><Textarea value={f.return_policy} onChange={(e) => set({ return_policy: e.target.value })} placeholder="Wrong or damaged items are exchanged within 3 days." /></Field>
        </div>
      </Card>
      <Card title="FAQs" actions={<Button size="sm" onClick={() => set({ faqs: [...f.faqs, { q: '', a: '' }] })}>+ Add</Button>}>
        {!f.faqs.length && <p className="text-sm text-ink-mute">Questions customers ask often, with the shop's answer.</p>}
        <div className="space-y-2">{f.faqs.map((x, i) => (
          <div key={i} className="grid gap-2 sm:grid-cols-[1fr_2fr_auto]">
            <Input placeholder="Question" value={x.q} onChange={(e) => set({ faqs: f.faqs.map((y, j) => (j === i ? { ...y, q: e.target.value } : y)) })} />
            <Input placeholder="Answer" value={x.a} onChange={(e) => set({ faqs: f.faqs.map((y, j) => (j === i ? { ...y, a: e.target.value } : y)) })} />
            <Button variant="ghost" onClick={() => set({ faqs: f.faqs.filter((_, j) => j !== i) })}>✕</Button>
          </div>
        ))}</div>
      </Card>
      <Card title="Words it must never use">
        <Input value={f.banned_words.join(', ')} onChange={(e) => set({ banned_words: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })} placeholder="Other shops, marketplaces …" />
      </Card>
      <p className="text-xs text-ink-mute">Each product's own notes for the AI (selling points, who it suits, FAQs) are on the product page.</p>
      <div className="flex gap-2"><Button variant="primary" disabled={!can('ai:write')} loading={save.isPending}
        onClick={() => save.mutate({ ...f, faqs: f.faqs.filter((x) => x.q.trim() && x.a.trim()) })}>Save</Button>{save.isSuccess && <span className="self-center text-sm text-emerald-700">Saved</span>}</div>
      <ErrorNote error={save.error} />
    </div>
  );
}

function ChannelsTab() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['settings', 'channels'], queryFn: () => api<{ channels: Channels }>('/admin/settings/channels') });
  const ints = useQuery({ queryKey: ['settings'], queryFn: () => api<{ integrations: { channels: { meta: boolean; whatsapp: boolean }; webhooks: { meta: string } } }>('/admin/settings'), retry: false });
  const save = useMutation({ mutationFn: (p: Partial<Channels>) => post<{ channels: Channels }>('/admin/settings/channels', p), onSuccess: (r) => qc.setQueryData(['settings', 'channels'], r) });
  const [web, setWeb] = useState<Channels['web'] | null>(null);
  useEffect(() => { if (q.data && !web) setWeb(q.data.channels.web); }, [q.data]);
  if (!q.data || !web) return <Spinner />;
  const c = q.data.channels;
  const meta = ints.data?.integrations.channels.meta;
  const wa = ints.data?.integrations.channels.whatsapp;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card title="Messenger & Instagram">
        <div className="space-y-3">
          {!meta && <p className="rounded-md bg-amber-50 p-2 text-sm text-amber-900">Set META_APP_SECRET, META_VERIFY_TOKEN and META_PAGE_ACCESS_TOKEN on the server, then subscribe your Meta app's webhook to <code className="text-xs">{ints.data?.integrations.webhooks.meta}</code> (messages, messaging_postbacks, message_echoes).</p>}
          <Toggle checked={c.messenger.enabled} onChange={(v) => save.mutate({ messenger: { ...c.messenger, enabled: v } })} label="Messenger" hint="Messages to your Facebook Page" disabled={!meta} />
          <Toggle checked={c.instagram.enabled} onChange={(v) => save.mutate({ instagram: { ...c.instagram, enabled: v } })} label="Instagram DMs" hint="Through the Page your Instagram account is linked to" disabled={!meta} />
        </div>
      </Card>
      <Card title="WhatsApp">
        {!wa && <p className="mb-3 rounded-md bg-amber-50 p-2 text-sm text-amber-900">Set WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID (WhatsApp Cloud API) on the server; the same Meta webhook delivers it.</p>}
        <Toggle checked={c.whatsapp.enabled} onChange={(v) => save.mutate({ whatsapp: { enabled: v } })} label="WhatsApp Business" disabled={!wa} />
      </Card>
      <Card title="Website chat" className="lg:col-span-2">
        <div className="grid gap-3 sm:grid-cols-2">
          <Toggle checked={web.enabled} onChange={(v) => setWeb({ ...web, enabled: v })} label="Show the chat on the website" />
          <span />
          <Field label="Greeting"><Input value={web.greeting} onChange={(e) => setWeb({ ...web, greeting: e.target.value })} /></Field>
          <Field label="When nobody can answer right away"><Input value={web.away_message} onChange={(e) => setWeb({ ...web, away_message: e.target.value })} /></Field>
          <div><Button onClick={() => save.mutate({ web })} loading={save.isPending}>Save</Button></div>
        </div>
      </Card>
      <ErrorNote error={save.error} />
    </div>
  );
}

type SimResult = { reply: { messages: string[]; cards: { title: string; price: number | null; image_url: string | null }[]; chips: string[]; images: string[] }; flags: string[]; handoff: boolean;
  handoff_reason: string; owner_note: string; would: string; memory: { stage: string; substage: string; interest_score: number; summary: string; intent: string };
  order: { confirmed: boolean; complete: boolean; name: string; phone: string | null; district: string | null; items: { variant_id: string; quantity: number }[] }; tools: { tool: string; input: unknown }[];
  usage: { model: string; input_tokens: number; output_tokens: number; ms: number } };

function Simulator() {
  const [chat, setChat] = useState<{ role: 'customer' | 'shop'; text: string }[]>([]);
  const [text, setText] = useState('');
  const [last, setLast] = useState<SimResult | null>(null);
  const run = useMutation({
    mutationFn: (transcript: typeof chat) => post<SimResult>('/admin/ai/simulate', { transcript }),
    onSuccess: (r, transcript) => { setLast(r); setChat([...transcript, ...r.reply.messages.map((m) => ({ role: 'shop' as const, text: m }))]); },
  });
  const say = () => { if (!text.trim()) return; const t = [...chat, { role: 'customer' as const, text: text.trim() }]; setChat(t); setText(''); run.mutate(t); };
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
      <Card title="Chat as a customer" actions={<Button size="sm" variant="ghost" onClick={() => { setChat([]); setLast(null); }}>Start over</Button>}>
        <div className="mb-3 min-h-[320px] space-y-2 rounded-lg bg-slate-50 p-3">
          {!chat.length && <p className="py-16 text-center text-sm text-ink-mute">Write the way your customers do ("dam koto?", a product name, "order korte chai"). Nothing is sent to anyone.</p>}
          {chat.map((m, i) => <div key={i} className={clsx('flex', m.role === 'shop' ? 'justify-start' : 'justify-end')}>
            <div className={clsx('max-w-[80%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm', m.role === 'shop' ? 'border border-line/70 bg-white shadow-sm' : 'bg-obsidian text-white')}>{m.text}</div></div>)}
          {last && !!last.reply.cards.length && <div className="flex gap-2 overflow-x-auto">{last.reply.cards.map((c, i) => (
            <div key={i} className="w-32 shrink-0 overflow-hidden rounded-lg border border-line bg-white text-xs">{c.image_url && <img src={c.image_url} alt="" className="h-20 w-full object-cover" />}<div className="p-1.5"><div className="truncate font-medium">{c.title}</div>{c.price !== null && taka(c.price)}</div></div>))}</div>}
          {last && !!last.reply.chips.length && <div className="flex flex-wrap gap-1">{last.reply.chips.map((c) => <button key={c} onClick={() => setText(c)} className="rounded-full border border-brand/40 bg-white px-2 py-0.5 text-xs text-brand">{c}</button>)}</div>}
          {run.isPending && <p className="text-xs text-ink-mute">typing…</p>}
        </div>
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); say(); }}><Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Customer says…" /><Button variant="primary" loading={run.isPending}>Send</Button></form>
        <ErrorNote error={run.error} />
      </Card>
      <Card title="What the AI decided">
        {!last ? <p className="text-sm text-ink-mute">Its judgement for each reply shows here.</p> : (
          <dl className="space-y-2 text-sm">
            <div><dt className="text-xs text-ink-mute">In your current mode it would</dt><dd className="font-medium">{last.would}</dd></div>
            {last.handoff && <div className="rounded-md bg-red-50 p-2 text-red-800">Hand-off: {last.handoff_reason}<br /><span className="text-xs">{last.owner_note}</span></div>}
            <div><dt className="text-xs text-ink-mute">Stage · intent · interest</dt><dd>{last.memory.stage}{last.memory.substage ? ` / ${last.memory.substage}` : ''} · {last.memory.intent} · {last.memory.interest_score}</dd></div>
            {last.memory.summary && <div><dt className="text-xs text-ink-mute">Summary</dt><dd>{last.memory.summary}</dd></div>}
            {(last.order.name || last.order.items.length > 0) && <div><dt className="text-xs text-ink-mute">Order</dt><dd>{last.order.confirmed ? '✓ confirmed, would be placed' : last.order.complete ? 'details complete, waiting for a yes' : 'collecting details'}</dd></div>}
            {!!last.tools.length && <div><dt className="text-xs text-ink-mute">Looked up</dt><dd className="text-xs">{last.tools.map((t, i) => <div key={i}>{t.tool} {JSON.stringify(t.input)}</div>)}</dd></div>}
            {!!last.flags.length && <div><dt className="text-xs text-ink-mute">Guards</dt><dd className="flex flex-wrap gap-1">{last.flags.map((f) => <Badge key={f} tone="orange">{f}</Badge>)}</dd></div>}
            <div className="text-xs text-ink-mute">{last.usage.model} · {num(last.usage.input_tokens)} in / {num(last.usage.output_tokens)} out · {(last.usage.ms / 1000).toFixed(1)}s</div>
          </dl>
        )}
      </Card>
    </div>
  );
}

function Usage() {
  const q = useQuery({ queryKey: ['ai-usage'], queryFn: () => api<{ by_day: { day: string; feature: string; outcome: string; runs: number; input_tokens: number; output_tokens: number; avg_ms: number }[];
    recent: { id: number; created_at: string; feature: string; outcome: string; error: string | null; model: string; input_tokens: number; output_tokens: number; latency_ms: number; conversation_name: string | null; channel: string | null }[];
    ai_orders: { count: number; value: number } }>('/admin/ai/usage') });
  if (!q.data) return <Spinner />;
  const totals = q.data.by_day.reduce((a, r) => ({ runs: a.runs + r.runs, tokens: a.tokens + r.input_tokens + r.output_tokens, answered: a.answered + (r.outcome === 'answered' ? r.runs : 0) }), { runs: 0, tokens: 0, answered: 0 });
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-4">
        <Card><div className="text-xs text-ink-mute">Turns (30 days)</div><div className="text-2xl font-semibold">{num(totals.runs)}</div></Card>
        <Card><div className="text-xs text-ink-mute">Answered on its own</div><div className="text-2xl font-semibold">{num(totals.answered)}</div></Card>
        <Card><div className="text-xs text-ink-mute">Tokens</div><div className="text-2xl font-semibold">{num(totals.tokens)}</div></Card>
        <Card><div className="text-xs text-ink-mute">Orders the AI took</div><div className="text-2xl font-semibold">{num(q.data.ai_orders.count)}</div><div className="text-xs text-ink-mute">{taka(q.data.ai_orders.value)}</div></Card>
      </div>
      <Card title="Recent turns" padded={false}>
        <Table head={['When', 'Chat', 'Outcome', 'Model', 'Tokens', 'Time']}>
          {q.data.recent.map((r) => <tr key={r.id}><Td>{dateTime(r.created_at)}</Td><Td>{r.conversation_name ?? (r.feature === 'simulator' ? 'Test chat' : '—')}</Td>
            <Td><Badge tone={r.outcome === 'failed' ? 'red' : r.outcome === 'answered' ? 'green' : r.outcome === 'handoff' ? 'orange' : 'grey'}>{r.outcome}</Badge>{r.error && <span className="ml-1 text-xs text-ink-mute">{r.error.slice(0, 60)}</span>}</Td>
            <Td className="text-xs">{r.model}</Td><Td className="tabular-nums">{num(r.input_tokens + r.output_tokens)}</Td><Td className="tabular-nums">{(r.latency_ms / 1000).toFixed(1)}s</Td></tr>)}
        </Table>
      </Card>
    </div>
  );
}
