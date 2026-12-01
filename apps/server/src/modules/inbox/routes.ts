// Admin inbox: every conversation from every channel in one list, the thread with the customer's record and orders
// beside it, replies, the AI's drafts waiting for a person, and turning a chat into an order.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { badRequest, conflict, notFound } from '../../lib/errors.ts';
import { actorOf, parse, qInt, requireStaff } from '../../http.ts';
import { runTurn, sendDraft } from '../ai/agent.ts';
import { deliveryRecord } from '../customers/service.ts';
import { createOrder, runOrderTx } from '../orders/service.ts';
import { INBOX_CHANNELS, ORDER_SOURCE, windowEndsAt } from './channels.ts';
import { deliverAndRecord, getConversation, setAiPaused } from './service.ts';
import { Billing } from '../orders/routes.ts';

const List = z.object({
  view: z.enum(['all', 'needs_you', 'unread', 'drafts', 'ai_paused', 'ordered', 'closed']).default('all'),
  channel: z.enum(INBOX_CHANNELS).optional(), stage: z.string().max(30).optional(), q: z.string().max(100).optional(),
  assigned: z.enum(['me', 'unassigned']).optional(), limit: qInt(50, 1, 200), offset: qInt(0, 0, 1e6),
});

export function registerInboxRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const R = { preHandler: requireStaff('inbox:read') };
  const W = { preHandler: requireStaff('inbox:write') };
  const pid = (req: { params: unknown }) => (req.params as { id: string }).id;

  app.get('/admin/inbox/counts', R, async () => (await db.query(`SELECT
      count(*) FILTER (WHERE status = 'open')::int AS open,
      count(*) FILTER (WHERE status = 'open' AND needs_human)::int AS needs_you,
      count(*) FILTER (WHERE unread_count > 0 AND status = 'open')::int AS unread,
      count(*) FILTER (WHERE ai_paused AND status = 'open')::int AS ai_paused,
      (SELECT count(DISTINCT conversation_id)::int FROM ai_drafts WHERE status IN ('ready', 'failed')) AS drafts
    FROM conversations WHERE channel <> 'simulator'`)).rows[0]);

  app.get('/admin/inbox/conversations', R, async (req) => {
    const f = parse(List, req.query);
    const where = [`c.channel <> 'simulator'`];
    const vals: unknown[] = [];
    const p = (v: unknown) => { vals.push(v); return `$${vals.length}`; };
    const view = {
      all: `c.status = 'open'`, needs_you: `c.status = 'open' AND c.needs_human`, unread: `c.status = 'open' AND c.unread_count > 0`,
      drafts: `EXISTS (SELECT 1 FROM ai_drafts d WHERE d.conversation_id = c.id AND d.status IN ('ready', 'failed'))`,
      ai_paused: `c.status = 'open' AND c.ai_paused`, ordered: `c.stage = 'ordered'`, closed: `c.status = 'closed'`,
    }[f.view];
    where.push(view);
    if (f.channel) where.push(`c.channel = ${p(f.channel)}`);
    if (f.stage) where.push(`c.stage = ${p(f.stage)}`);
    if (f.assigned === 'me') where.push(`c.assigned_to = ${p(req.staff!.id)}`);
    if (f.assigned === 'unassigned') where.push('c.assigned_to IS NULL');
    if (f.q) where.push(`(c.name ILIKE ${p(`%${f.q.replace(/[%_]/g, '')}%`)} OR c.phone ILIKE $${vals.length} OR c.username ILIKE $${vals.length} OR c.last_message_preview ILIKE $${vals.length})`);
    const w = where.join(' AND ');
    const rows = (await db.query(`SELECT c.id, c.channel, c.name, c.username, c.avatar_url, c.phone, c.status, c.unread_count, c.last_message_at, c.last_inbound_at,
        c.last_message_preview, c.stage, c.substage, c.interest_score, c.needs_human, c.handoff_reason, c.ai_paused, c.assigned_to, c.customer_id,
        (SELECT d.reason FROM ai_drafts d WHERE d.conversation_id = c.id AND d.status IN ('ready', 'failed') ORDER BY d.created_at DESC LIMIT 1) AS draft_reason
      FROM conversations c WHERE ${w} ORDER BY c.needs_human DESC, c.last_message_at DESC NULLS LAST LIMIT ${f.limit} OFFSET ${f.offset}`, vals)).rows as { channel: 'web'; last_inbound_at: Date | null }[];
    const count = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM conversations c WHERE ${w}`, vals)).rows[0].n;
    return { conversations: rows.map((r) => ({ ...r, reply_window_ends_at: windowEndsAt(r.channel, r.last_inbound_at) })), count };
  });

  app.get('/admin/inbox/conversations/:id', R, async (req) => {
    const c = await getConversation(ctx, pid(req));
    const before = Number((req.query as { before?: string }).before) || null;
    const messages = (await db.query(`SELECT m.*, s.name AS staff_name FROM messages m LEFT JOIN staff_users s ON s.id = m.staff_id
      WHERE m.conversation_id = $1 ${before ? 'AND m.id < $2' : ''} AND NOT (m.author = 'system' AND m.text = '') ORDER BY m.id DESC LIMIT 100`, before ? [c.id, before] : [c.id])).rows.reverse();
    const drafts = (await db.query(`SELECT * FROM ai_drafts WHERE conversation_id = $1 AND status IN ('ready', 'failed') ORDER BY created_at DESC`, [c.id])).rows;
    const customer = c.customer_id ? (await db.query('SELECT id, name, phone, email, tags, notes, is_blocked FROM customers WHERE id = $1', [c.customer_id])).rows[0] : null;
    const orders = (await db.query(`SELECT id, display_id, status, payment_status, fulfillment_status, total, placed_at, created_via FROM orders
      WHERE deleted_at IS NULL AND (conversation_id = $1 OR ($2::text IS NOT NULL AND customer_id = $2)) ORDER BY created_at DESC LIMIT 20`, [c.id, c.customer_id])).rows;
    const interested = c.interested_product_id ? (await db.query('SELECT id, title, handle, thumbnail FROM products WHERE id = $1', [c.interested_product_id])).rows[0] : null;
    return { conversation: { ...c, reply_window_ends_at: windowEndsAt(c.channel, c.last_inbound_at) }, messages, drafts, customer, orders, interested_product: interested,
      delivery_record: await deliveryRecord(db, c.phone ?? (customer as { phone?: string } | undefined)?.phone) };
  });

  // A person replies. By default the AI steps back for this chat (a person is handling it); resume it any time.
  app.post('/admin/inbox/conversations/:id/messages', W, async (req) => {
    const b = parse(z.object({ text: z.string().trim().max(4000).default(''), images: z.array(z.string().url().max(2000)).max(5).default([]),
      product_handles: z.array(z.string()).max(10).default([]), pause_ai: z.boolean().default(true) }), req.body);
    if (!b.text && !b.images.length && !b.product_handles.length) throw badRequest('empty_reply', 'Write something to send');
    const cards = b.product_handles.length ? (await db.query<{ handle: string; title: string; thumbnail: string | null; price: number }>(
      `SELECT p.handle, p.title, p.thumbnail, (SELECT min(price) FROM variants v WHERE v.product_id = p.id AND v.deleted_at IS NULL) AS price FROM products p WHERE p.handle = ANY($1) AND p.deleted_at IS NULL`,
      [b.product_handles])).rows.map((p) => ({ handle: p.handle, title: p.title, price: p.price, image_url: p.thumbnail, url: `${ctx.config.storefrontUrl}/products/${p.handle}` })) : [];
    const out = await deliverAndRecord(ctx, pid(req), { messages: b.text ? [b.text] : [], images: b.images, cards, chips: [] }, { author: 'staff', staff_id: req.staff!.id });
    await db.query(`UPDATE ai_drafts SET status = 'superseded' WHERE conversation_id = $1 AND status IN ('ready', 'failed')`, [pid(req)]);
    if (b.pause_ai) await setAiPaused(ctx, pid(req), true, 'staff_replied');
    return out;
  });

  app.post('/admin/inbox/conversations/:id', W, async (req) => {
    const id = pid(req);
    const b = parse(z.object({
      ai_paused: z.boolean().optional(), status: z.enum(['open', 'closed']).optional(), assigned_to: z.string().nullable().optional(),
      staff_notes: z.string().max(5000).optional(), name: z.string().trim().max(100).optional(), needs_human: z.boolean().optional(),
      followup_at: z.coerce.date().nullable().optional(), stage: z.string().max(30).optional(),
    }), req.body);
    await getConversation(ctx, id);
    if (b.ai_paused !== undefined) await setAiPaused(ctx, id, b.ai_paused, b.ai_paused ? 'paused_by_staff' : null);
    const cols = Object.entries(b).filter(([k, v]) => k !== 'ai_paused' && v !== undefined);
    if (cols.length) await db.query(`UPDATE conversations SET ${cols.map(([k], i) => `${k} = $${i + 2}`).join(', ')}${b.needs_human === false ? ', handoff_reason = NULL' : ''}, updated_at = now() WHERE id = $1`,
      [id, ...cols.map(([, v]) => v)]);
    ctx.events.publish('conversation.updated', { conversation_id: id });
    return { ok: true };
  });

  app.post('/admin/inbox/conversations/:id/read', R, async (req) => {
    await db.query('UPDATE conversations SET unread_count = 0 WHERE id = $1', [pid(req)]);
    ctx.events.publish('conversation.updated', { conversation_id: pid(req) });
    return { ok: true };
  });

  // Ask the AI for a draft now (even when replies are off or the chat is paused).
  app.post('/admin/inbox/conversations/:id/draft', W, async (req) => runTurn(ctx, pid(req), { force_draft: true }));

  // Turn the chat into an order: what the AI collected, corrected by staff in the form.
  app.post('/admin/inbox/conversations/:id/order', { preHandler: requireStaff('orders:write') }, async (req) => {
    const c = await getConversation(ctx, pid(req));
    const b = parse(z.object({
      customer: z.object({ name: z.string().trim().min(1).max(100), phone: z.string().max(30), alt_phone: z.string().max(30).nullable().optional() }),
      shipping: z.object({ address: z.string().trim().min(3).max(500), area: z.string().max(100).nullable().optional(), district: z.string().min(2).max(60) }),
      billing: Billing.nullable().optional(),
      items: z.array(z.object({ variant_id: z.string().nullable().optional(), quantity: z.number().int().min(1).max(1000), unit_price: z.number().min(0).optional(), title: z.string().max(300).optional() })).min(1).max(50),
      status: z.enum(['pending', 'confirmed']).default('confirmed'), shipping_total: z.number().min(0).optional(), discount_total: z.number().min(0).optional(),
      customer_note: z.string().max(1000).nullable().optional(), advance: z.object({ amount: z.number().min(0), method: z.enum(['bkash', 'nagad', 'bank', 'cash', 'other']), reference: z.string().max(100).nullable().optional() }).nullable().optional(),
    }), req.body);
    const created = await runOrderTx(ctx, (tx, emit) => createOrder(tx, {
      ...b, source: ORDER_SOURCE[c.channel] as 'messenger', created_via: 'staff', payment_method: 'cod', conversation_id: c.id,
    }, actorOf(req), emit));
    await db.query(`UPDATE conversations SET needs_human = false, collected_order = '{}' WHERE id = $1`, [c.id]);
    return created;
  });

  // ----- drafts -----
  app.get('/admin/inbox/drafts', R, async () => ({
    drafts: (await db.query(`SELECT d.*, c.name, c.channel, c.last_message_preview, c.last_inbound_at FROM ai_drafts d JOIN conversations c ON c.id = d.conversation_id
      WHERE d.status IN ('ready', 'failed') ORDER BY d.created_at`)).rows,
  }));
  app.post('/admin/inbox/drafts/:id/send', W, async (req) => {
    const b = parse(z.object({ messages: z.array(z.string().trim().min(1).max(2000)).min(1).max(5).optional(), chips: z.array(z.string().max(20)).max(4).optional(),
      drop_cards: z.boolean().default(false) }), req.body);
    try {
      return await sendDraft(ctx, pid(req), actorOf(req), b);
    } catch (e) {
      if ((e as { code?: string }).code === 'draft_gone') throw conflict('draft_gone', (e as Error).message);
      throw e;
    }
  });
  app.post('/admin/inbox/drafts/:id/discard', W, async (req) => {
    const r = (await db.query<{ conversation_id: string }>(`UPDATE ai_drafts SET status = 'discarded', decided_by = $2, decided_at = now() WHERE id = $1 AND status IN ('ready', 'failed') RETURNING conversation_id`,
      [pid(req), req.staff!.id])).rows[0];
    if (!r) throw notFound('No such draft');
    ctx.events.publish('draft.updated', { conversation_id: r.conversation_id });
    return { ok: true };
  });
}
