// One Meta app delivers Messenger, Instagram and WhatsApp to /webhooks/meta.
//   GET   the subscription handshake (hub.verify_token must equal META_VERIFY_TOKEN)
//   POST  events, signed: X-Hub-Signature-256 = sha256 HMAC of the raw body with META_APP_SECRET
//
// Customer messages go through recordInbound (deduped by Meta's message id). A card's "Order this" button comes back
// as a postback and is recorded as the customer's words plus a marker the AI understands. An echo of a message
// the Page sent that we did not send ourselves means a person answered from Meta's own inbox: it is recorded as a
// staff message and the AI pauses for that chat, so the two never talk over each other.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Ctx } from '../../context.ts';
import { hmacSha256, safeEqual } from '../../lib/crypto.ts';
import { unauthorized } from '../../lib/errors.ts';
import type { Channel } from './channels.ts';
import { recordInbound, setAiPaused, type Attachment } from './service.ts';

type MetaMessaging = {
  sender?: { id: string }; recipient?: { id: string }; timestamp?: number;
  message?: { mid?: string; text?: string; is_echo?: boolean; quick_reply?: { payload?: string }; attachments?: { type?: string; payload?: { url?: string; title?: string } }[] };
  postback?: { mid?: string; title?: string; payload?: string; referral?: { ref?: string; source?: string; ad_id?: string } };
  referral?: { ref?: string; source?: string; ad_id?: string };
};

const ATT_TYPES = new Set(['image', 'audio', 'video', 'file']);

// Best effort: the customer's name and picture the first time they write (Messenger / Instagram profile API).
async function profileOf(ctx: Ctx, channel: Channel, id: string) {
  const token = ctx.config.secrets.metaPageAccessToken;
  if (!token) return {};
  const fields = channel === 'instagram' ? 'name,username,profile_pic' : 'first_name,last_name,profile_pic';
  const res = await ctx.fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(id)}?fields=${fields}`, {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  if (!res?.ok) return {};
  const j = await res.json().catch(() => ({})) as { first_name?: string; last_name?: string; name?: string; username?: string; profile_pic?: string };
  return { name: j.name ?? [j.first_name, j.last_name].filter(Boolean).join(' '), username: j.username ?? null, avatar_url: j.profile_pic ?? null };
}

async function handleMessaging(ctx: Ctx, channel: 'messenger' | 'instagram', e: MetaMessaging) {
  const at = e.timestamp ? new Date(e.timestamp) : new Date();
  // An echo: the Page sent this (to e.recipient). Ours are already stored under their mid; anything else is a person.
  if (e.message?.is_echo) {
    const customer = e.recipient?.id;
    const mid = e.message.mid;
    if (!customer || !mid) return;
    const conv = (await ctx.db.query<{ id: string }>('SELECT id FROM conversations WHERE channel = $1 AND external_id = $2', [channel, customer])).rows[0];
    if (!conv) return;
    const known = await ctx.db.query('SELECT 1 FROM messages WHERE conversation_id = $1 AND (external_id = $2 OR $2 = ANY(extra_external_ids))', [conv.id, mid]);
    if (known.rows[0]) return;
    await ctx.db.query(`INSERT INTO messages (conversation_id, direction, author, text, external_id, delivery, created_at) VALUES ($1, 'out', 'staff', $2, $3, 'sent', $4)`,
      [conv.id, e.message.text ?? '[sent from Meta]', mid, at]);
    await setAiPaused(ctx, conv.id, true, 'Replied from Meta inbox');
    return;
  }
  const from = e.sender?.id;
  if (!from) return;
  let text = e.message?.text ?? '';
  let messageId = e.message?.mid ?? null;
  const attachments: Attachment[] = [];
  for (const a of e.message?.attachments ?? []) {
    if (a.type && ATT_TYPES.has(a.type) && a.payload?.url) attachments.push({ type: a.type as Attachment['type'], url: a.payload.url });
    else if (a.type) text = text || `[sent a ${a.type}${a.payload?.title ? `: ${a.payload.title}` : ''}]`;
  }
  if (e.postback) {
    const p = e.postback.payload ?? '';
    const handle = /^ORDER (\S+)$/.exec(p)?.[1];
    text = handle ? `${e.postback.title ?? 'I want to order this'} [tap: order ${handle}]` : e.postback.title ?? p;
    messageId = e.postback.mid ?? `pb:${from}:${e.timestamp}`;
  }
  if (!text && !attachments.length) return;
  const ref = e.referral ?? e.postback?.referral;
  const known = (await ctx.db.query('SELECT 1 FROM conversations WHERE channel = $1 AND external_id = $2', [channel, from])).rows[0];
  const profile = known ? {} : await profileOf(ctx, channel, from);
  await recordInbound(ctx, {
    channel, external_id: from, ...profile, text, attachments, message_id: messageId, at,
    referral: ref ? { kind: ref.ad_id ? 'ad' : 'ref', ref: ref.ad_id ?? ref.ref ?? ref.source ?? '' } : null,
  });
}

type WaChange = { value?: { contacts?: { wa_id: string; profile?: { name?: string } }[];
  messages?: { from: string; id: string; timestamp?: string; type: string; text?: { body?: string }; button?: { text?: string };
    interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } }; image?: { caption?: string }; referral?: { source_url?: string; source_id?: string } }[] } };

async function handleWhatsapp(ctx: Ctx, change: WaChange) {
  const v = change.value ?? {};
  for (const m of v.messages ?? []) {
    const name = v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name ?? null;
    const text = m.text?.body ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? m.button?.text
      ?? (m.type === 'image' ? `[sent a photo]${m.image?.caption ? ` ${m.image.caption}` : ''}` : `[sent a ${m.type}]`);
    await recordInbound(ctx, {
      channel: 'whatsapp', external_id: m.from, name, phone: m.from, text, message_id: m.id,
      at: m.timestamp ? new Date(Number(m.timestamp) * 1000) : new Date(),
      referral: m.referral ? { kind: 'ad', ref: m.referral.source_id ?? m.referral.source_url ?? '' } : null,
    });
  }
}

export function registerChannelWebhooks(app: FastifyInstance, ctx: Ctx) {
  app.get('/webhooks/meta', async (req, reply) => {
    const q = req.query as Record<string, string>;
    const token = ctx.config.secrets.metaVerifyToken;
    if (q['hub.mode'] === 'subscribe' && token && safeEqual(String(q['hub.verify_token'] ?? ''), token)) return reply.type('text/plain').send(q['hub.challenge'] ?? '');
    throw unauthorized('verify token mismatch');
  });

  app.post('/webhooks/meta', async (req: FastifyRequest & { rawBody?: Buffer }) => {
    const secret = ctx.config.secrets.metaAppSecret;
    const sig = String(req.headers['x-hub-signature-256'] ?? '');
    if (!secret || !req.rawBody || !safeEqual(sig, `sha256=${hmacSha256(secret, req.rawBody)}`)) throw unauthorized('bad signature');
    const body = req.body as { object?: string; entry?: { messaging?: MetaMessaging[]; changes?: WaChange[] }[] };
    const channels = await ctx.settings.get('channels');
    try {
      for (const entry of body.entry ?? []) {
        if (body.object === 'page' && channels.messenger.enabled) for (const e of entry.messaging ?? []) await handleMessaging(ctx, 'messenger', e);
        else if (body.object === 'instagram' && channels.instagram.enabled) for (const e of entry.messaging ?? []) await handleMessaging(ctx, 'instagram', e);
        else if (body.object === 'whatsapp_business_account' && channels.whatsapp.enabled) for (const c of entry.changes ?? []) await handleWhatsapp(ctx, c);
      }
    } catch (e) {
      // Meta retries a failed delivery for hours: log, and still answer 200 so one bad event doesn't block the rest.
      ctx.log.error({ error: String((e as Error)?.stack ?? e) }, 'meta webhook event failed');
    }
    return { ok: true };
  });
}
