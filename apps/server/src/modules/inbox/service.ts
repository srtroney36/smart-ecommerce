// The unified inbox. Two functions carry every message:
//   recordInbound    a customer wrote (any channel): the conversation is found or made, the message stored once
//                    (webhook retries are deduped by the channel's message id), and message.received published,
//                    which is what wakes the AI agent.
//   deliverAndRecord we write (staff, the AI, the system): sent through the channel's adapter, then stored with what
//                    the channel actually showed. The only sender in the system.
import type { Ctx } from '../../context.ts';
import { badRequest, conflict, notFound } from '../../lib/errors.ts';
import { newId } from '../../lib/ids.ts';
import { normalizePhone } from '../../lib/phone.ts';
import { findOrCreateCustomer } from '../customers/service.ts';
import { CAPABILITIES, isEmptyReply, shapeReply, windowOpen, type Channel, type Reply } from './channels.ts';
import { sendOnChannel } from './gateway.ts';

export type Attachment = { type: 'image' | 'audio' | 'video' | 'file'; url: string };
export type ConversationRow = {
  id: string; channel: Channel; external_id: string; customer_id: string | null; name: string; phone: string | null; status: string;
  ai_paused: boolean; ai_paused_reason: string | null; last_inbound_at: Date | null; stage: string; substage: string; interest_score: number;
  summary: string; preferences: string; objections: string; interested_product_id: string | null; collected_order: Record<string, unknown>;
  needs_human: boolean; ai_owner_note: string; referral: Record<string, unknown> | null; unread_count: number;
};

const preview = (text: string, attachments: Attachment[]) => (text.trim() || (attachments.length ? `[${attachments[0].type}]` : '')).slice(0, 160);

export async function getConversation(ctx: Ctx, id: string) {
  const c = (await ctx.db.query<ConversationRow>('SELECT * FROM conversations WHERE id = $1', [id])).rows[0];
  if (!c) throw notFound('No such conversation');
  return c;
}

export async function recordInbound(ctx: Ctx, m: {
  channel: Channel; external_id: string; name?: string | null; username?: string | null; avatar_url?: string | null; phone?: string | null;
  text: string; attachments?: Attachment[]; message_id?: string | null; referral?: Record<string, unknown> | null; at?: Date;
}): Promise<{ conversation_id: string; message_id: number | null; duplicate: boolean }> {
  const attachments = (m.attachments ?? []).slice(0, 10);
  const at = m.at ?? new Date();
  const out = await ctx.db.tx(async (tx) => {
    let conv = (await tx.query<{ id: string; customer_id: string | null; name: string }>(
      'SELECT id, customer_id, name FROM conversations WHERE channel = $1 AND external_id = $2 FOR UPDATE', [m.channel, m.external_id])).rows[0];
    if (!conv) {
      const id = newId('conversation');
      const phone = normalizePhone(m.phone ?? (m.channel === 'whatsapp' ? m.external_id : null));
      // WhatsApp gives us the number: the customer record links at once.
      const customerId = phone ? await findOrCreateCustomer(tx, { phone, name: m.name }) : null;
      await tx.query(`INSERT INTO conversations (id, channel, external_id, customer_id, name, username, avatar_url, phone, referral)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [id, m.channel, m.external_id, customerId, m.name ?? '', m.username ?? null, m.avatar_url ?? null, phone,
        m.referral ? JSON.stringify(m.referral) : null]);
      conv = { id, customer_id: customerId, name: m.name ?? '' };
    }
    if (m.message_id) {
      const dup = (await tx.query<{ id: number }>('SELECT id FROM messages WHERE conversation_id = $1 AND (external_id = $2 OR $2 = ANY(extra_external_ids))', [conv.id, m.message_id])).rows[0];
      if (dup) return { conversation_id: conv.id, message_id: dup.id, duplicate: true };
    }
    const r = await tx.query<{ id: number }>(`INSERT INTO messages (conversation_id, direction, author, text, attachments, external_id, delivery, created_at)
      VALUES ($1, 'in', 'customer', $2, $3, $4, 'received', $5) RETURNING id`, [conv.id, m.text.slice(0, 20000), JSON.stringify(attachments), m.message_id ?? null, at]);
    await tx.query(`UPDATE conversations SET last_message_at = $2, last_inbound_at = $2, last_message_preview = $3, unread_count = unread_count + 1, status = 'open',
      name = CASE WHEN name = '' THEN COALESCE($4, '') ELSE name END, username = COALESCE($5, username), avatar_url = COALESCE($6, avatar_url),
      referral = COALESCE(referral, $7), updated_at = now() WHERE id = $1`,
    [conv.id, at, preview(m.text, attachments), m.name ?? null, m.username ?? null, m.avatar_url ?? null, m.referral ? JSON.stringify(m.referral) : null]);
    return { conversation_id: conv.id, message_id: r.rows[0].id, duplicate: false };
  });
  if (!out.duplicate && out.message_id) {
    ctx.events.publish('message.received', { conversation_id: out.conversation_id, message_id: out.message_id });
    ctx.events.publish('conversation.updated', { conversation_id: out.conversation_id });
  }
  return out;
}

export type DeliverOptions = { author: 'staff' | 'ai' | 'system'; staff_id?: string | null; ai_meta?: Record<string, unknown> | null; ignore_window?: boolean };

export async function deliverAndRecord(ctx: Ctx, conversationId: string, reply: Reply, o: DeliverOptions) {
  const c = await getConversation(ctx, conversationId);
  const shaped = shapeReply(reply, CAPABILITIES[c.channel]);
  if (isEmptyReply(shaped)) throw badRequest('empty_reply', 'Nothing to send');
  if (!o.ignore_window && !windowOpen(c.channel, c.last_inbound_at)) {
    throw conflict('window_closed', 'The customer last wrote more than 24 hours ago. Meta only allows replies within 24 hours of their last message.');
  }
  const sent = await sendOnChannel(ctx, c.channel, c.external_id, shaped);
  const text = shaped.messages.join('\n\n');
  const payload = shaped.images.length || shaped.cards.length || shaped.chips.length ? { images: shaped.images, cards: shaped.cards, chips: shaped.chips } : null;
  const r = await ctx.db.tx(async (tx) => {
    // Every id the channel gave (one per bubble) is remembered, so Meta's echo of our own message isn't taken for the owner typing.
    const ids = sent.ok ? sent.external_ids : [];
    const ins = await tx.query<{ id: number }>(`INSERT INTO messages (conversation_id, direction, author, staff_id, text, payload, ai_meta, external_id, extra_external_ids, delivery, error)
      VALUES ($1, 'out', $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [conversationId, o.author, o.staff_id ?? null, text, payload ? JSON.stringify(payload) : null, o.ai_meta ? JSON.stringify(o.ai_meta) : null,
      ids[0] ?? null, ids.slice(1), sent.ok ? 'sent' : 'failed', sent.ok ? null : `${sent.error}${sent.message ? `: ${sent.message}` : ''}`]);
    if (sent.ok) {
      await tx.query(`UPDATE conversations SET last_message_at = now(), last_message_preview = $2, unread_count = 0, updated_at = now() WHERE id = $1`,
        [conversationId, (o.author === 'ai' ? '🤖 ' : '') + preview(text, [])]);
    }
    return ins.rows[0].id;
  });
  ctx.events.publish('message.sent', { conversation_id: conversationId, message_id: r });
  ctx.events.publish('conversation.updated', { conversation_id: conversationId });
  if (!sent.ok) throw conflict('send_failed', sent.message ?? 'The message could not be sent', { message_id: r });
  return { message_id: r };
}

export async function setAiPaused(ctx: Ctx, conversationId: string, paused: boolean, reason: string | null) {
  await ctx.db.query(`UPDATE conversations SET ai_paused = $2, ai_paused_reason = $3, updated_at = now() WHERE id = $1`, [conversationId, paused, paused ? reason : null]);
  ctx.events.publish('conversation.updated', { conversation_id: conversationId });
}

// The customer gave a phone number in the chat: link the conversation to their customer record.
export async function linkCustomerByPhone(ctx: Ctx, conversationId: string, phone: string, name?: string) {
  const p = normalizePhone(phone);
  if (!p) return null;
  return ctx.db.tx(async (tx) => {
    const cid = await findOrCreateCustomer(tx, { phone: p, name });
    await tx.query('UPDATE conversations SET customer_id = COALESCE(customer_id, $2), phone = COALESCE(phone, $3) WHERE id = $1', [conversationId, cid, p]);
    return cid;
  });
}
