// The outbound gateway: one way to write to a customer on any channel. Adapters only send; the inbox
// (service.ts deliverAndRecord, the one place that sends AND stores) records what went out.
//
//   web        nothing to send: the message is stored and the visitor's open stream (webchat.ts) picks it up.
//   messenger  Meta Send API with the Page token: text, images, a generic-template carousel, quick replies.
//   instagram  the same Send API (Messenger API for Instagram, through the Page the account is linked to).
//   whatsapp   WhatsApp Cloud API: text, images, reply buttons; cards become text with a link.
import type { Ctx } from '../../context.ts';
import { toE164 } from '../../lib/phone.ts';
import type { Channel, Reply } from './channels.ts';

const GRAPH = 'https://graph.facebook.com/v21.0';

export type SendResult = { ok: true; external_ids: string[] } | { ok: false; error: string; retryable: boolean; message?: string };

type Adapter = (ctx: Ctx, to: string, r: Reply) => Promise<SendResult>;

async function graphPost(ctx: Ctx, path: string, token: string, body: unknown): Promise<{ ok: boolean; id?: string; error?: string; status: number }> {
  const res = await ctx.fetch(`${GRAPH}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body), signal: AbortSignal.timeout(20_000),
  }).catch((e: Error) => ({ ok: false, status: 0, json: async () => ({ error: { message: e.message } }) }) as unknown as Response);
  const j = await res.json().catch(() => ({})) as { message_id?: string; messages?: { id: string }[]; error?: { message?: string; code?: number } };
  return { ok: res.ok, id: j.message_id ?? j.messages?.[0]?.id, error: j.error?.message, status: res.status };
}

// Messenger and Instagram share the Send API.
const metaAdapter: Adapter = async (ctx, to, r) => {
  const token = ctx.config.secrets.metaPageAccessToken;
  if (!token) return { ok: false, error: 'channel_not_connected', retryable: false, message: 'META_PAGE_ACCESS_TOKEN is not set' };
  const ids: string[] = [];
  const send = async (message: unknown) => {
    const out = await graphPost(ctx, '/me/messages', token, { recipient: { id: to }, messaging_type: 'RESPONSE', message });
    if (!out.ok) throw Object.assign(new Error(out.error ?? `HTTP ${out.status}`), { retryable: out.status === 0 || out.status >= 500 });
    if (out.id) ids.push(out.id);
  };
  try {
    const quick = r.chips.length ? { quick_replies: r.chips.map((c) => ({ content_type: 'text', title: c, payload: c })) } : {};
    const texts = [...r.messages];
    // Quick replies ride on the last message sent: the last text, or a carousel.
    const lastText = r.cards.length ? null : texts.pop() ?? null;
    for (const t of texts) await send({ text: t.slice(0, 2000) });
    for (const url of r.images) await send({ attachment: { type: 'image', payload: { url, is_reusable: true } } });
    if (r.cards.length) {
      await send({
        attachment: { type: 'template', payload: { template_type: 'generic', elements: r.cards.slice(0, 10).map((c) => ({
          title: c.title.slice(0, 80), subtitle: c.price != null ? `৳${c.price}` : undefined, image_url: c.image_url ?? undefined,
          buttons: [
            { type: 'postback', title: 'Order this', payload: `ORDER ${c.handle}` },
            ...(c.url ? [{ type: 'web_url', url: c.url, title: 'View' }] : []),
          ],
        })) } },
        ...quick,
      });
    } else if (lastText) await send({ text: lastText.slice(0, 2000), ...quick });
    return { ok: true, external_ids: ids };
  } catch (e) {
    return { ok: false, error: 'send_failed', retryable: !!(e as { retryable?: boolean }).retryable, message: String((e as Error).message).slice(0, 300) };
  }
};

const whatsappAdapter: Adapter = async (ctx, to, r) => {
  const { whatsappToken: token, whatsappPhoneNumberId: phoneId } = ctx.config.secrets;
  if (!token || !phoneId) return { ok: false, error: 'channel_not_connected', retryable: false, message: 'WhatsApp is not configured' };
  const ids: string[] = [];
  const recipient = to.startsWith('+') || to.startsWith('88') ? to.replace(/^\+/, '') : toE164(to).slice(1);
  const send = async (payload: Record<string, unknown>) => {
    const out = await graphPost(ctx, `/${phoneId}/messages`, token, { messaging_product: 'whatsapp', recipient_type: 'individual', to: recipient, ...payload });
    if (!out.ok) throw Object.assign(new Error(out.error ?? `HTTP ${out.status}`), { retryable: out.status === 0 || out.status >= 500 });
    if (out.id) ids.push(out.id);
  };
  try {
    const texts = [...r.messages];
    const last = r.chips.length ? texts.pop() ?? 'Choose one:' : null;
    for (const t of texts) await send({ type: 'text', text: { body: t.slice(0, 4096), preview_url: true } });
    for (const link of r.images) await send({ type: 'image', image: { link } });
    if (last) {
      await send({ type: 'interactive', interactive: { type: 'button', body: { text: last.slice(0, 1024) },
        action: { buttons: r.chips.slice(0, 3).map((c, i) => ({ type: 'reply', reply: { id: `chip_${i}`, title: c.slice(0, 20) } })) } } });
    }
    return { ok: true, external_ids: ids };
  } catch (e) {
    return { ok: false, error: 'send_failed', retryable: !!(e as { retryable?: boolean }).retryable, message: String((e as Error).message).slice(0, 300) };
  }
};

const storedOnly: Adapter = async () => ({ ok: true, external_ids: [] });

const ADAPTERS: Record<Channel, Adapter> = {
  messenger: metaAdapter, instagram: metaAdapter, whatsapp: whatsappAdapter, web: storedOnly, simulator: storedOnly,
};

// Send, trying again (twice, backing off) when the failure is worth another try.
export async function sendOnChannel(ctx: Ctx, channel: Channel, to: string, r: Reply): Promise<SendResult> {
  let last: SendResult = { ok: false, error: 'not_tried', retryable: false };
  for (let attempt = 0; attempt < 3; attempt++) {
    last = await ADAPTERS[channel](ctx, to, r);
    if (last.ok || !last.retryable) return last;
    await new Promise((res) => setTimeout(res, 500 * 3 ** attempt));
  }
  return last;
}
