// Transactional email through Resend (RESEND_API_KEY), with one plain, mobile-friendly template.
import type { Ctx } from '../../context.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const taka = (n: number) => `৳${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export async function sendEmail(ctx: Ctx, to: string, subject: string, html: string) {
  const key = ctx.config.secrets.resendApiKey;
  const n = (await ctx.settings.get('notifications')).email;
  const store = await ctx.settings.get('store');
  if (!key || !n.enabled || !n.from_email) return { ok: false, error: 'not_configured' };
  const res = await ctx.fetch('https://api.resend.com/emails', {
    method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: `${n.from_name || store.name} <${n.from_email}>`, to: [to], subject, html }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  return { ok: !!res?.ok };
}

export type EmailOrder = { display_id: number; customer_name: string; total: number; shipping_total: number; discount_total: number; payment_method: string;
  shipping_address: string; shipping_district: string; items: { title: string; variant_title: string | null; quantity: number; unit_price: number }[] };

export function orderEmail(storeName: string, color: string, heading: string, intro: string, o: EmailOrder, extra = '') {
  const rows = o.items.map((i) => `<tr><td style="padding:6px 0">${esc(i.title)}${i.variant_title ? ` <span style="color:#6b7280">(${esc(i.variant_title)})</span>` : ''} × ${i.quantity}</td>
    <td style="padding:6px 0;text-align:right">${taka(i.unit_price * i.quantity)}</td></tr>`).join('');
  return `<!doctype html><html><body style="margin:0;background:#f4f4f5;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111827">
  <div style="max-width:560px;margin:0 auto;padding:24px">
    <div style="background:#fff;border-radius:12px;padding:24px">
      <div style="font-weight:700;font-size:18px;color:${esc(color)}">${esc(storeName)}</div>
      <h1 style="font-size:20px;margin:16px 0 8px">${esc(heading)}</h1>
      <p style="margin:0 0 16px;color:#374151">${esc(intro)}</p>
      <div style="font-size:13px;color:#6b7280;margin-bottom:8px">Order #${o.display_id}</div>
      <table style="width:100%;border-collapse:collapse;font-size:14px">${rows}
        <tr><td style="padding:6px 0;border-top:1px solid #e5e7eb">Delivery</td><td style="padding:6px 0;border-top:1px solid #e5e7eb;text-align:right">${taka(o.shipping_total)}</td></tr>
        ${o.discount_total > 0 ? `<tr><td style="padding:6px 0">Discount</td><td style="padding:6px 0;text-align:right">−${taka(o.discount_total)}</td></tr>` : ''}
        <tr><td style="padding:6px 0;font-weight:700">Total</td><td style="padding:6px 0;text-align:right;font-weight:700">${taka(o.total)}</td></tr>
      </table>
      <p style="font-size:13px;color:#6b7280;margin:16px 0 0">Deliver to: ${esc(o.customer_name)}, ${esc(o.shipping_address)}, ${esc(o.shipping_district)}</p>
      ${extra}
    </div>
  </div></body></html>`;
}
