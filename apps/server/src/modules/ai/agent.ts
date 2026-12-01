// The AI sales agent: wakes on every customer message, waits out a burst, runs one turn, and does what the shop's
// modes allow (Settings → AI):
//
//   replies  off        nothing; staff answer from the inbox.
//            suggest    the reply waits as a draft; a person sends it as is, edits it, or discards it.
//            automatic  the reply is sent at once, unless a guard holds it for review (an unverified amount).
//   orders   off        a customer ready to order is flagged for a person.
//            suggest    the agent drafts the order; a person places it (Orders → AI drafts).
//            act_tell   the agent places the order and tells staff (Telegram).
//            automatic  the agent places the order quietly.
//   A hand-off always pauses the agent for that chat and leaves its suggested words as a draft for staff.
//
// Burst handling: each new message restarts a short pause (burst_pause_ms); only the last one runs a turn, and a
// newer message aborts a turn already running (its reply would answer an old question). After the model answers,
// the turn is dropped if the customer wrote again or a person stepped in meanwhile.
import type { Ctx } from '../../context.ts';
import { newId } from '../../lib/ids.ts';
import { shopDay, shopDayStart } from '../../lib/time.ts';
import { AI_ACTOR, type Actor } from '../../http.ts';
import { listProducts, type ProductJson } from '../catalog/service.ts';
import { deliveryFee, zones } from '../commerce/pricing.ts';
import { createOrder, runOrderTx } from '../orders/service.ts';
import { sendTelegram } from '../notifications/handlers.ts';
import { ORDER_SOURCE, windowEndsAt, windowOpen, type Card, type Reply } from '../inbox/channels.ts';
import { deliverAndRecord, getConversation, linkCustomerByPhone, setAiPaused, type ConversationRow } from '../inbox/service.ts';
import type { AgentOutput } from './contract.ts';
import { guardReply, type Catalog, type CleanOrder, type Guarded } from './guards.ts';
import { factsFor, STABLE } from './prompt.ts';
import { aiConfigured, runModelTurn, type ChatMessage, type TurnResult } from './provider.ts';
import { newFacts, TOOL_DEFS, toolRunner } from './tools.ts';

type MsgRow = { id: number; direction: 'in' | 'out'; author: string; text: string; attachments: { type: string; url: string }[]; payload: { cards?: { handle: string }[]; images?: string[] } | null };

// ---------------------------------------------------------------- building a turn

async function catalogSnapshot(ctx: Ctx) {
  const products = (await listProducts(ctx.db, { status: 'published', limit: 300, offset: 0 })).products;
  const catalog: Catalog = { handles: new Set(), variants: new Map() };
  const amounts = new Set<number>();
  for (const p of products) {
    catalog.handles.add(p.handle);
    for (const v of p.variants) {
      catalog.variants.set(v.id, { handle: p.handle, price: v.price, available: p.is_made_to_order || v.available === null || v.available > 0 });
      for (let q = 1; q <= 5; q++) amounts.add(Math.round(v.price * q * 100) / 100);
      if (v.compare_at_price) amounts.add(v.compare_at_price);
    }
  }
  for (const z of await zones(ctx.db)) for (let q = 1; q <= 6; q++) amounts.add(deliveryFee(z, q, 0));
  return { products, catalog, amounts };
}

// The conversation as the model reads it: customer messages as the user, everything the shop sent as the assistant,
// with what was shown beyond words noted ("[sent cards: ...]") so it doesn't repeat itself.
export function chatFromRows(rows: MsgRow[]): { messages: ChatMessage[]; sentCards: Set<string>; customerBurst: string } {
  const sentCards = new Set<string>();
  const messages: ChatMessage[] = [];
  for (const r of rows) {
    if (r.direction === 'in') {
      const images = (r.attachments ?? []).filter((a) => a.type === 'image' && /^https:\/\//.test(a.url)).map((a) => a.url);
      const other = (r.attachments ?? []).filter((a) => a.type !== 'image').map((a) => `[sent a ${a.type}]`);
      messages.push({ role: 'user', content: [r.text, ...other].filter(Boolean).join(' ') || (images.length ? '(photo)' : ''), images });
    } else {
      const cards = r.payload?.cards?.map((c) => c.handle) ?? [];
      cards.forEach((h) => sentCards.add(h));
      const notes = [cards.length ? `[sent cards: ${cards.join(', ')}]` : '', r.payload?.images?.length ? '[sent photo]' : ''].filter(Boolean).join(' ');
      const who = r.author === 'staff' ? '[staff] ' : '';
      const text = `${who}${r.text}${notes ? ` ${notes}` : ''}`.trim();
      if (text) messages.push({ role: 'assistant', content: text });
    }
  }
  while (messages.length && messages[0].role === 'assistant') messages.shift();
  // Only the latest few customer photos are sent to the model.
  let budget = 3;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.images?.length) { m.images = m.images.slice(0, budget); budget -= m.images.length; }
  }
  const lastOut = rows.reduce((n, r, i) => (r.direction === 'out' ? i : n), -1);
  const customerBurst = rows.slice(lastOut + 1).filter((r) => r.direction === 'in').map((r) => r.text).join('\n');
  return { messages, sentCards, customerBurst };
}

function memoryNote(c: Pick<ConversationRow, 'name' | 'phone' | 'stage' | 'substage' | 'interest_score' | 'summary' | 'preferences' | 'objections' | 'collected_order' | 'referral' | 'channel'>, interested: string | null) {
  return `\n\n---\n(Shop notes about this customer, not written by them)\nChannel: ${c.channel}. Name on the account: ${c.name || 'unknown'}.${c.phone ? ` Phone on file: ${c.phone}.` : ''}
Stage so far: ${c.stage}${c.substage ? ` / ${c.substage}` : ''}, interest ${c.interest_score}.${c.summary ? `\nSummary: ${c.summary}` : ''}${c.preferences ? `\nPreferences: ${c.preferences}` : ''}${c.objections ? `\nObjections: ${c.objections}` : ''}${interested ? `\nProduct they were looking at: ${interested}` : ''}${c.referral ? `\nCame from: ${JSON.stringify(c.referral)}` : ''}${Object.keys(c.collected_order ?? {}).length ? `\nOrder details collected so far: ${JSON.stringify(c.collected_order)}` : ''}`;
}

function buildReply(ctx: Ctx, g: Guarded, products: ProductJson[]): Reply {
  const byHandle = new Map(products.map((p) => [p.handle, p]));
  const cards: Card[] = g.show_products.map((h) => byHandle.get(h)!).filter(Boolean).map((p) => ({
    handle: p.handle, title: p.title, price: Math.min(...p.variants.map((v) => v.price)), image_url: p.thumbnail ?? p.images[0]?.url ?? null,
    url: `${ctx.config.storefrontUrl}/products/${p.handle}`,
  }));
  const image = g.send_image ? byHandle.get(g.send_image)?.thumbnail ?? null : null;
  return { messages: g.messages, images: image && /^https?:\/\//.test(image) ? [image] : [], cards, chips: g.quick_replies };
}

export type TurnOutcome =
  | { outcome: 'skipped'; reason: string }
  | { outcome: 'answered' | 'drafted' | 'handoff' | 'failed'; reason?: string; reply?: Reply; flags?: string[]; draft_id?: string; order_id?: string | null };

// ---------------------------------------------------------------- one live turn

async function logRun(ctx: Ctx, conversationId: string | null, feature: 'reply' | 'draft' | 'simulator', r: TurnResult | null, outcome: string, ms: number, error?: string) {
  await ctx.db.query(`INSERT INTO ai_runs (conversation_id, feature, provider, model, input_tokens, output_tokens, tool_calls, latency_ms, outcome, error)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, [conversationId, feature, r?.provider ?? ctx.config.secrets.ai.provider, r?.model ?? ctx.config.secrets.ai.model ?? 'default',
    r?.input_tokens ?? 0, r?.output_tokens ?? 0, r?.tool_calls ?? 0, ms, outcome, error?.slice(0, 500) ?? null]).catch(() => {});
}

async function saveDraft(ctx: Ctx, c: ConversationRow, forMessage: number, reply: Reply, order: CleanOrder | null, reason: string, error?: string) {
  const id = newId('draft');
  await ctx.db.tx(async (tx) => {
    await tx.query(`UPDATE ai_drafts SET status = 'superseded' WHERE conversation_id = $1 AND status IN ('ready', 'failed')`, [c.id]);
    await tx.query(`INSERT INTO ai_drafts (id, conversation_id, for_message_id, status, reply, reason, error, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, c.id, forMessage, error ? 'failed' : 'ready', JSON.stringify({ ...reply, order }), reason, error ?? null, windowEndsAt(c.channel, c.last_inbound_at)]);
  });
  ctx.events.publish('draft.updated', { conversation_id: c.id });
  return id;
}

async function applyMemory(ctx: Ctx, c: ConversationRow, out: AgentOutput, g: Guarded) {
  const collected = { ...(c.collected_order ?? {}),
    ...Object.fromEntries(Object.entries({ name: g.order.name, phone: g.order.phone, address: g.order.address, area: g.order.area, district: g.order.district })
      .filter(([, v]) => v)), ...(g.order.items.length ? { items: g.order.items } : {}) };
  const committed = ['ready_to_order', 'ordered'];
  // Never move a committed buyer backwards (a model slip), unless they clearly went to support or were lost.
  const stage = committed.includes(c.stage) && !committed.includes(out.stage) && !['support', 'lost'].includes(out.stage) ? c.stage : out.stage;
  await ctx.db.query(`UPDATE conversations SET stage = $2, substage = $3, interest_score = $4, intent = $5, summary = $6, preferences = $7, objections = $8,
    collected_order = $9, needs_human = needs_human OR $10, ai_owner_note = CASE WHEN $11 <> '' THEN $11 ELSE ai_owner_note END,
    interested_product_id = COALESCE((SELECT id FROM products WHERE handle = $12), interested_product_id),
    name = CASE WHEN $13 <> '' AND (name = '' OR name = 'Website visitor') THEN $13 ELSE name END, updated_at = now() WHERE id = $1`,
  [c.id, stage, out.substage.slice(0, 60), Math.max(0, Math.min(100, Math.round(out.interest_score))), out.intent, out.summary.slice(0, 1000),
    out.preferences.slice(0, 1000), out.objections.slice(0, 1000), JSON.stringify(collected), g.needs_human, g.owner_note.slice(0, 1500),
    out.product_handle, out.customer_name.trim().slice(0, 100)]);
  if (g.order.phone) await linkCustomerByPhone(ctx, c.id, g.order.phone, g.order.name || undefined);
}

// Place (or propose) the order the customer agreed to in the chat, as the orders mode allows.
export async function applyAiOrder(ctx: Ctx, conversationId: string, order: CleanOrder, actor: Actor = AI_ACTOR): Promise<{ order_id: string | null; note: string }> {
  if (!order.confirmed || !order.phone || !order.district) return { order_id: null, note: 'incomplete' };
  const mode = (await ctx.settings.get('ai')).orders;
  const c = await getConversation(ctx, conversationId);
  // One order per agreement: an AI order for this chat in the last 6 hours means this is the same one.
  const recent = (await ctx.db.query<{ id: string }>(`SELECT id FROM orders WHERE conversation_id = $1 AND created_via = 'ai' AND created_at > now() - interval '6 hours'
    AND status <> 'cancelled' AND deleted_at IS NULL LIMIT 1`, [conversationId])).rows[0];
  if (recent) return { order_id: recent.id, note: 'already_ordered' };
  if (mode === 'off') {
    await ctx.db.query(`UPDATE conversations SET needs_human = true, ai_owner_note = $2 WHERE id = $1`,
      [conversationId, `Ready to order: ${order.name}, ${order.phone}, ${order.address}, ${order.district}. Take the order by hand.`]);
    ctx.events.publish('conversation.updated', { conversation_id: conversationId });
    return { order_id: null, note: 'flagged' };
  }
  try {
    const created = await runOrderTx(ctx, (tx, emit) => createOrder(tx, {
      status: mode === 'suggest' ? 'draft' : 'pending', source: ORDER_SOURCE[c.channel] as 'messenger', created_via: 'ai',
      customer: { name: order.name || c.name || 'Customer', phone: order.phone! }, shipping: { address: order.address, area: order.area || null, district: order.district! },
      payment_method: 'cod', items: order.items, conversation_id: conversationId, storefront: true,
      metadata: { ai_payment_preference: order.payment_method },
    }, actor, emit));
    if (mode === 'act_tell') await sendTelegram(ctx, `🤖 The AI took order #${created.display_id} in a ${c.channel} chat (${order.name}, ৳${created.total}).\n${ctx.config.adminUrl}/orders/${created.id}`);
    if (mode === 'suggest') {
      await ctx.db.query(`UPDATE conversations SET needs_human = true, ai_owner_note = $2 WHERE id = $1`, [conversationId, `The AI drafted order #${created.display_id}: approve it in Orders.`]);
      ctx.events.publish('conversation.updated', { conversation_id: conversationId });
    }
    return { order_id: created.id, note: mode };
  } catch (e) {
    // Out of stock, a district typo the guard missed ...: a person takes it from here.
    await ctx.db.query(`UPDATE conversations SET needs_human = true, ai_owner_note = $2 WHERE id = $1`, [conversationId, `The AI could not place the order: ${(e as Error).message}`]);
    ctx.events.publish('conversation.updated', { conversation_id: conversationId });
    return { order_id: null, note: 'failed' };
  }
}

export async function runTurn(ctx: Ctx, conversationId: string, o: { signal?: AbortSignal; force_draft?: boolean } = {}): Promise<TurnOutcome> {
  const ai = await ctx.settings.get('ai');
  if (ai.replies === 'off' && !o.force_draft) return { outcome: 'skipped', reason: 'off' };
  const c = await getConversation(ctx, conversationId);
  if (c.channel === 'simulator') return { outcome: 'skipped', reason: 'simulator' };
  if (c.ai_paused && !o.force_draft) return { outcome: 'skipped', reason: 'paused' };
  if (!windowOpen(c.channel, c.last_inbound_at)) return { outcome: 'skipped', reason: 'window_closed' };
  if (!aiConfigured(ctx)) return { outcome: 'skipped', reason: 'no_provider' };
  const today = shopDayStart(shopDay());
  const used = (await ctx.db.query<{ chat: number; all: number }>(`SELECT count(*) FILTER (WHERE conversation_id = $1)::int AS chat, count(*)::int AS all FROM ai_runs
    WHERE created_at >= $2 AND feature IN ('reply', 'draft') AND outcome <> 'skipped'`, [conversationId, today])).rows[0];
  if (used.chat >= ai.per_chat_daily_limit) return { outcome: 'skipped', reason: 'chat_limit' };
  if (used.all >= ai.daily_limit) return { outcome: 'skipped', reason: 'daily_limit' };

  // System messages (the web chat's "we'll reply shortly") are not part of the conversation the agent answers.
  const rows = (await ctx.db.query<MsgRow>(`SELECT id, direction, author, text, attachments, payload FROM messages WHERE conversation_id = $1
    AND (direction = 'in' OR delivery = 'sent') AND author <> 'system' ORDER BY id DESC LIMIT 30`, [conversationId])).rows.reverse();
  const newestIn = [...rows].reverse().find((r) => r.direction === 'in');
  if (!newestIn) return { outcome: 'skipped', reason: 'nothing_to_answer' };
  if (rows[rows.length - 1].direction === 'out' && !o.force_draft) return { outcome: 'skipped', reason: 'already_answered' };

  const started = Date.now();
  const snap = await catalogSnapshot(ctx);
  const { messages, sentCards, customerBurst } = chatFromRows(rows);
  if (!messages.length) return { outcome: 'skipped', reason: 'nothing_to_answer' };
  const interested = c.interested_product_id ? snap.products.find((p) => p.id === c.interested_product_id)?.handle ?? null : null;
  messages[messages.length - 1] = { ...messages[messages.length - 1], content: messages[messages.length - 1].content + memoryNote(c, interested) };
  const facts = newFacts();
  let result: TurnResult;
  try {
    result = await runModelTurn(ctx, { stable: STABLE, facts: await factsFor(ctx, ai), messages, tools: TOOL_DEFS, exec: toolRunner(ctx, facts), signal: o.signal });
  } catch (e) {
    if (o.signal?.aborted) { await logRun(ctx, conversationId, 'reply', null, 'skipped', Date.now() - started, 'stale'); return { outcome: 'skipped', reason: 'stale' }; }
    const msg = String((e as Error).message);
    await logRun(ctx, conversationId, 'reply', null, 'failed', Date.now() - started, msg);
    // Staff see a failed row in the queue with Try again.
    const draftId = await saveDraft(ctx, c, newestIn.id, { messages: [], images: [], cards: [], chips: [] }, null, 'failed', msg);
    return { outcome: 'failed', reason: msg, draft_id: draftId };
  }

  // The chat moved on while the model was writing: this answer would reply to an old message.
  const latest = (await ctx.db.query<{ id: number; direction: string }>(`SELECT id, direction FROM messages WHERE conversation_id = $1 AND author <> 'system' ORDER BY id DESC LIMIT 1`, [conversationId])).rows[0];
  const fresh = await getConversation(ctx, conversationId);
  // A newer customer message, or a person answered meanwhile: this reply is stale.
  if (latest.id !== newestIn.id || (fresh.ai_paused && !o.force_draft)) {
    await logRun(ctx, conversationId, 'reply', result, 'skipped', Date.now() - started, 'stale');
    return { outcome: 'skipped', reason: 'stale' };
  }

  const allowed = new Set([...snap.amounts, ...facts.amounts]);
  const g = guardReply(result.output, { banned: ai.banned_words, allowedAmounts: allowed, catalog: snap.catalog, customerText: customerBurst, sentCards });
  const reply = buildReply(ctx, g, snap.products);
  await applyMemory(ctx, fresh, result.output, g);
  const aiMeta = { intent: result.output.intent, stage: result.output.stage, flags: g.flags, model: result.model, tools: result.tool_calls };

  if (g.handoff) {
    await ctx.db.query(`UPDATE conversations SET needs_human = true, handoff_reason = $2, handoff_at = now() WHERE id = $1`, [conversationId, g.handoff_reason.slice(0, 300)]);
    await setAiPaused(ctx, conversationId, true, 'handoff');
    const draftId = await saveDraft(ctx, fresh, newestIn.id, reply, null, 'handoff');
    await logRun(ctx, conversationId, 'reply', result, 'handoff', Date.now() - started);
    const n = await ctx.settings.get('notifications');
    if (n.telegram.handoff) await sendTelegram(ctx, `🙋 ${fresh.name || 'A customer'} on ${fresh.channel} needs you: ${g.handoff_reason}\n${g.owner_note}\n${ctx.config.adminUrl}/inbox/${conversationId}`);
    return { outcome: 'handoff', reply, flags: g.flags, draft_id: draftId };
  }

  if (ai.replies === 'automatic' && !g.hold_for_review && !o.force_draft) {
    try {
      await deliverAndRecord(ctx, conversationId, reply, { author: 'ai', ai_meta: aiMeta });
    } catch (e) {
      const draftId = await saveDraft(ctx, fresh, newestIn.id, reply, g.order, 'failed', String((e as Error).message));
      await logRun(ctx, conversationId, 'reply', result, 'failed', Date.now() - started, String((e as Error).message));
      return { outcome: 'failed', reason: String((e as Error).message), draft_id: draftId };
    }
    const placed = g.order.confirmed ? await applyAiOrder(ctx, conversationId, g.order) : null;
    await logRun(ctx, conversationId, 'reply', result, 'answered', Date.now() - started);
    return { outcome: 'answered', reply, flags: g.flags, order_id: placed?.order_id ?? null };
  }

  const draftId = await saveDraft(ctx, fresh, newestIn.id, reply, g.order.confirmed ? g.order : null, g.hold_for_review ? 'price_check' : 'suggest');
  await logRun(ctx, conversationId, 'draft', result, 'drafted', Date.now() - started);
  return { outcome: 'drafted', reply, flags: g.flags, draft_id: draftId };
}

// A person sends a waiting draft (as written, or edited). An order the draft carried is then applied.
export async function sendDraft(ctx: Ctx, draftId: string, actor: Actor, edited?: { messages?: string[]; chips?: string[]; drop_cards?: boolean }) {
  const d = (await ctx.db.query<{ conversation_id: string; status: string; reply: Reply & { order?: CleanOrder | null }; reason: string }>(
    'SELECT conversation_id, status, reply, reason FROM ai_drafts WHERE id = $1', [draftId])).rows[0];
  if (!d || d.status !== 'ready') throw Object.assign(new Error('This draft is no longer waiting'), { code: 'draft_gone' });
  const reply: Reply = {
    messages: edited?.messages ?? d.reply.messages, images: d.reply.images ?? [], cards: edited?.drop_cards ? [] : d.reply.cards ?? [], chips: edited?.chips ?? d.reply.chips ?? [],
  };
  const unedited = !edited?.messages || JSON.stringify(edited.messages) === JSON.stringify(d.reply.messages);
  await deliverAndRecord(ctx, d.conversation_id, reply, { author: d.reason === 'handoff' || !unedited ? 'staff' : 'ai', staff_id: actor.id, ai_meta: { draft: draftId, approved_by: actor.name, edited: !unedited } });
  await ctx.db.query(`UPDATE ai_drafts SET status = 'sent', decided_by = $2, decided_at = now() WHERE id = $1`, [draftId, actor.id]);
  ctx.events.publish('draft.updated', { conversation_id: d.conversation_id });
  const order = d.reply.order ? await applyAiOrder(ctx, d.conversation_id, d.reply.order, { id: actor.id, name: `${actor.name} (AI draft)` }) : null;
  return { order_id: order?.order_id ?? null };
}

// ---------------------------------------------------------------- the simulator ("try as a customer")

export async function simulate(ctx: Ctx, transcript: { role: 'customer' | 'shop'; text: string }[]) {
  const ai = await ctx.settings.get('ai');
  if (!aiConfigured(ctx)) throw Object.assign(new Error('Set AI_API_KEY on the server to use the AI'), { code: 'no_provider' });
  const started = Date.now();
  const snap = await catalogSnapshot(ctx);
  const rows: MsgRow[] = transcript.map((t, i) => ({ id: i + 1, direction: t.role === 'customer' ? 'in' : 'out', author: t.role === 'customer' ? 'customer' : 'ai', text: t.text, attachments: [], payload: null }));
  const { messages, sentCards, customerBurst } = chatFromRows(rows);
  if (!messages.length) throw Object.assign(new Error('Write a customer message first'), { code: 'empty' });
  const facts = newFacts();
  const result = await runModelTurn(ctx, { stable: STABLE, facts: await factsFor(ctx, ai), messages, tools: TOOL_DEFS, exec: toolRunner(ctx, facts) });
  await logRun(ctx, null, 'simulator', result, 'answered', Date.now() - started);
  const g = guardReply(result.output, { banned: ai.banned_words, allowedAmounts: new Set([...snap.amounts, ...facts.amounts]), catalog: snap.catalog, customerText: customerBurst, sentCards });
  return {
    reply: buildReply(ctx, g, snap.products), flags: g.flags, handoff: g.handoff, handoff_reason: g.handoff_reason, needs_human: g.needs_human, owner_note: g.owner_note,
    would: g.handoff ? 'hand over to staff' : ai.replies === 'automatic' && !g.hold_for_review ? 'send' : ai.replies === 'off' ? 'stay silent (replies are off)' : 'wait as a draft',
    memory: { stage: result.output.stage, substage: result.output.substage, interest_score: result.output.interest_score, summary: result.output.summary, intent: result.output.intent },
    order: g.order, tools: result.trace, usage: { model: result.model, input_tokens: result.input_tokens, output_tokens: result.output_tokens, ms: Date.now() - started },
  };
}

// ---------------------------------------------------------------- waking up

export function startAgent(ctx: Ctx) {
  if (process.env.AI_AUTORUN === 'false') return;
  const state = new Map<string, { seq: number; timer: NodeJS.Timeout | null; abort: AbortController | null }>();
  ctx.events.on('message.received', async ({ conversation_id }) => {
    const ai = await ctx.settings.get('ai');
    if (ai.replies === 'off') return;
    const s = state.get(conversation_id) ?? { seq: 0, timer: null, abort: null };
    state.set(conversation_id, s);
    const my = ++s.seq;
    s.abort?.abort();
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(async () => {
      if (s.seq !== my) return;
      const ac = new AbortController();
      s.abort = ac;
      try {
        const r = await runTurn(ctx, conversation_id, { signal: ac.signal });
        ctx.log.info({ conversation: conversation_id, outcome: r.outcome, reason: 'reason' in r ? r.reason : undefined }, 'ai turn');
      } catch (e) {
        ctx.log.error({ conversation: conversation_id, error: String((e as Error)?.stack ?? e) }, 'ai turn failed');
      } finally {
        if (s.abort === ac) s.abort = null;
        if (s.seq === my) state.delete(conversation_id);
      }
    }, ai.burst_pause_ms);
    s.timer.unref?.();
  });
}
