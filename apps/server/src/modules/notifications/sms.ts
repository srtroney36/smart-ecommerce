// SMS through any HTTP gateway (most Bangladeshi providers: BulkSMSBD, SSL Wireless, Alpha, ...). Settings →
// Notifications → SMS holds the URL; the key is SMS_API_KEY.
//   With placeholders: https://bulksmsbd.net/api/smsapi?api_key={api_key}&type=text&number={number}&senderid={sender}&message={message}
//                      is called with GET, each placeholder URL-encoded.
//   Without:           the URL gets a form POST with api_key, senderid, number, message.
import type { Ctx } from '../../context.ts';
import { normalizePhone } from '../../lib/phone.ts';

export async function sendSms(ctx: Ctx, to: string, text: string): Promise<{ ok: boolean; error?: string }> {
  const s = (await ctx.settings.get('notifications')).sms;
  const key = ctx.config.secrets.smsApiKey;
  const phone = normalizePhone(to);
  if (!s.api_url || !key || !phone) return { ok: false, error: 'not_configured' };
  const number = `88${phone}`;
  try {
    let res: Response;
    if (/\{(api_key|number|message|sender)\}/.test(s.api_url)) {
      const url = s.api_url.replace('{api_key}', encodeURIComponent(key)).replace('{number}', encodeURIComponent(number))
        .replace('{sender}', encodeURIComponent(s.sender_id)).replace('{message}', encodeURIComponent(text));
      res = await ctx.fetch(url, { signal: AbortSignal.timeout(15_000) });
    } else {
      res = await ctx.fetch(s.api_url, {
        method: 'POST', signal: AbortSignal.timeout(15_000),
        body: new URLSearchParams({ api_key: key, senderid: s.sender_id, number, message: text }),
      });
    }
    if (!res.ok) return { ok: false, error: `http_${res.status}` };
    return { ok: true };
  } catch (e) {
    ctx.log.warn({ error: String((e as Error).message) }, 'sms failed');
    return { ok: false, error: 'network' };
  }
}
