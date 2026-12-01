// The website chat (the storefront's widget). A visitor holds a signed token "<visitor id>.<signature>" kept in their
// browser; with it they read their conversation, write, and listen for replies over Server-Sent Events. What they
// are shown is only what was meant for them: words, pictures, product cards, chips (never AI notes or internal
// fields).
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { hmacSha256, safeEqual } from '../../lib/crypto.ts';
import { forbidden, unauthorized } from '../../lib/errors.ts';
import { newToken } from '../../lib/ids.ts';
import { normalizePhone } from '../../lib/phone.ts';
import { parse } from '../../http.ts';
import { deliverAndRecord, linkCustomerByPhone, recordInbound } from './service.ts';

const sign = (ctx: Ctx, visitor: string) => `${visitor}.${hmacSha256(ctx.config.cookieSecret, `webchat:${visitor}`).slice(0, 32)}`;
function visitorOf(ctx: Ctx, req: FastifyRequest): string {
  const raw = String(req.headers['x-chat-token'] ?? (req.query as { token?: string }).token ?? '');
  const [visitor, sig] = raw.split('.');
  if (!visitor || !sig || !safeEqual(raw, sign(ctx, visitor))) throw unauthorized('Chat session expired');
  return visitor;
}

const VISIBLE = `SELECT id, direction, author, text, attachments, payload, created_at FROM messages
  WHERE conversation_id = $1 AND (direction = 'in' OR delivery = 'sent') AND (text <> '' OR payload IS NOT NULL OR attachments <> '[]'::jsonb)`;

export function registerWebchatRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const enabled = async () => {
    const c = await ctx.settings.get('channels');
    if (!c.web.enabled) throw forbidden('Chat is switched off');
    return c.web;
  };
  const convOf = async (visitor: string) => (await db.query<{ id: string }>(`SELECT id FROM conversations WHERE channel = 'web' AND external_id = $1`, [visitor])).rows[0]?.id ?? null;

  app.post('/store/chat/session', async (req) => {
    const web = await enabled();
    const b = parse(z.object({ token: z.string().max(200).optional() }), req.body);
    let visitor: string | null = null;
    if (b.token) {
      const [v] = b.token.split('.');
      if (v && safeEqual(b.token, sign(ctx, v))) visitor = v;
    }
    visitor ??= `v${newToken(12)}`;
    const conv = await convOf(visitor);
    const messages = conv ? (await db.query(`${VISIBLE} ORDER BY id DESC LIMIT 50`, [conv])).rows.reverse() : [];
    return { token: sign(ctx, visitor), greeting: web.greeting, color: web.color, messages };
  });

  app.get('/store/chat/messages', async (req) => {
    await enabled();
    const conv = await convOf(visitorOf(ctx, req));
    const after = Number((req.query as { after?: string }).after ?? 0) || 0;
    if (!conv) return { messages: [] };
    return { messages: (await db.query(`${VISIBLE} AND id > $2 ORDER BY id LIMIT 100`, [conv, after])).rows };
  });

  app.post('/store/chat/messages', { config: { rateLimit: 'chat' } }, async (req) => {
    const web = await enabled();
    const visitor = visitorOf(ctx, req);
    const b = parse(z.object({
      text: z.string().trim().max(2000).default(''), name: z.string().trim().max(100).optional(), phone: z.string().max(30).optional(),
      // The page the visitor is on: a product page tells the AI which product "dam koto?" is about.
      page: z.string().max(300).optional(), images: z.array(z.string().url().max(2000)).max(4).default([]),
    }), req.body);
    if (!b.text && !b.images.length) return { ok: true };
    const images = b.images.filter((u) => u.startsWith(ctx.config.publicUrl) || (ctx.config.s3?.publicUrl && u.startsWith(ctx.config.s3.publicUrl)));
    const product = b.page && /^\/(?:[a-z]{2}\/)?products\/([a-z0-9-]{1,100})/.exec(b.page)?.[1];
    const r = await recordInbound(ctx, {
      channel: 'web', external_id: visitor, name: b.name ?? (req.customer?.name || 'Website visitor'), phone: b.phone ?? req.customer?.phone ?? null,
      text: b.text, attachments: images.map((url) => ({ type: 'image' as const, url })),
      referral: product ? { kind: 'product_page', ref: product } : null,
    });
    if (product) await db.query(`UPDATE conversations SET interested_product_id = COALESCE((SELECT id FROM products WHERE handle = $2), interested_product_id) WHERE id = $1`, [r.conversation_id, product]);
    if (b.phone && normalizePhone(b.phone)) await linkCustomerByPhone(ctx, r.conversation_id, b.phone, b.name);
    // Nobody will answer at once (the AI only suggests, is off or paused): say so, once an hour at most.
    const ai = await ctx.settings.get('ai');
    const conv = (await db.query<{ ai_paused: boolean }>('SELECT ai_paused FROM conversations WHERE id = $1', [r.conversation_id])).rows[0];
    if (ai.replies !== 'automatic' || conv.ai_paused) {
      const recent = await db.query(`SELECT 1 FROM messages WHERE conversation_id = $1 AND direction = 'out' AND created_at > now() - interval '1 hour' LIMIT 1`, [r.conversation_id]);
      if (!recent.rows[0] && web.away_message) {
        await deliverAndRecord(ctx, r.conversation_id, { messages: [web.away_message], images: [], cards: [], chips: [] }, { author: 'system' }).catch(() => {});
      }
    }
    return { ok: true, message_id: r.message_id };
  });

  // Live replies. The stream sends each new visible message of this visitor's conversation as it is stored.
  app.get('/store/chat/stream', async (req, reply) => {
    await enabled();
    const visitor = visitorOf(ctx, req);
    reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': ctx.config.storefrontUrl });
    reply.raw.write(': connected\n\n');
    let conv = await convOf(visitor);
    const push = async (messageId: number) => {
      conv ??= await convOf(visitor);
      if (!conv) return;
      const m = (await db.query(`${VISIBLE} AND id = $2`, [conv, messageId])).rows[0];
      if (m) reply.raw.write(`event: message\ndata: ${JSON.stringify(m)}\n\n`);
    };
    const off = ctx.events.tap((name, payload) => {
      const p = payload as { conversation_id?: string; message_id?: number };
      if ((name === 'message.sent' || name === 'message.received') && p.message_id && (!conv || p.conversation_id === conv)) void push(p.message_id).catch(() => {});
    });
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);
    req.raw.on('close', () => { off(); clearInterval(ping); });
    return reply;
  });
}
