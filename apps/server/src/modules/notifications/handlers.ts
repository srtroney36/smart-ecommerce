// Who hears about what. Customers: email / SMS on order placed, confirmed, shipped, cancelled (each switchable in
// Settings → Notifications). Staff: Telegram on a new order and when the AI hands a chat over.
import type { Ctx } from '../../context.ts';
import { orderEmail, sendEmail, type EmailOrder } from './email.ts';
import { sendSms } from './sms.ts';

export async function sendTelegram(ctx: Ctx, text: string) {
  const token = ctx.config.secrets.telegramBotToken;
  const t = (await ctx.settings.get('notifications')).telegram;
  if (!token || !t.enabled || !t.chat_id) return false;
  const res = await ctx.fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: t.chat_id, text: text.slice(0, 4000), disable_web_page_preview: true }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  return !!res?.ok;
}

async function loadOrder(ctx: Ctx, id: string) {
  return (await ctx.db.query<EmailOrder & { customer_email: string | null; customer_phone: string; source: string; created_via: string; status: string }>(
    `SELECT o.display_id, o.customer_name, o.customer_email, o.customer_phone, o.total, o.shipping_total, o.discount_total, o.payment_method, o.shipping_address,
       o.shipping_district, o.source, o.created_via, o.status,
       (SELECT json_agg(json_build_object('title', i.title, 'variant_title', i.variant_title, 'quantity', i.quantity, 'unit_price', i.unit_price) ORDER BY i.position) FROM order_items i WHERE i.order_id = o.id) AS items
     FROM orders o WHERE o.id = $1`, [id])).rows[0];
}

export function registerNotificationHandlers(ctx: Ctx) {
  const notify = async (orderId: string, kind: 'placed' | 'confirmed' | 'shipped' | 'cancelled') => {
    const o = await loadOrder(ctx, orderId);
    if (!o) return;
    const n = await ctx.settings.get('notifications');
    const store = await ctx.settings.get('store');
    const texts = {
      placed: { subject: `Order #${o.display_id} received`, heading: 'Thank you for your order!', intro: 'We have received your order and will confirm it shortly.',
        sms: `${store.name}: order #${o.display_id} received, total ৳${o.total}. We will call to confirm.` },
      confirmed: { subject: `Order #${o.display_id} confirmed`, heading: 'Your order is confirmed', intro: 'We are getting it ready for delivery.',
        sms: `${store.name}: order #${o.display_id} is confirmed and being prepared.` },
      shipped: { subject: `Order #${o.display_id} is on its way`, heading: 'Your order is on its way', intro: 'Your parcel has been handed to the courier.',
        sms: `${store.name}: order #${o.display_id} is on its way. Track: ${ctx.config.storefrontUrl}/order-tracking?order=${o.display_id}` },
      cancelled: { subject: `Order #${o.display_id} cancelled`, heading: 'Your order was cancelled', intro: 'If this is a surprise, just reply or call us.',
        sms: `${store.name}: order #${o.display_id} was cancelled. Questions? Call ${store.hotline || store.order_phone}.` },
    }[kind];
    const emailOn = { placed: n.email.order_placed, confirmed: false, shipped: n.email.order_shipped, cancelled: n.email.order_cancelled }[kind];
    const smsOn = { placed: n.sms.order_placed, confirmed: n.sms.order_confirmed, shipped: n.sms.order_shipped, cancelled: false }[kind];
    if (emailOn && o.customer_email) await sendEmail(ctx, o.customer_email, texts.subject, orderEmail(store.name, store.primary_color, texts.heading, texts.intro, o));
    if (n.sms.enabled && smsOn) await sendSms(ctx, o.customer_phone, texts.sms);
    if (kind === 'placed' && n.telegram.new_order) {
      const via = o.created_via === 'ai' ? ' (taken by the AI)' : '';
      await sendTelegram(ctx, `🛒 New order #${o.display_id}${via}\n${o.customer_name} · ${o.customer_phone}\n${o.items.map((i) => `${i.quantity} × ${i.title}`).join('\n')}\nTotal ৳${o.total} · ${o.source}\n${ctx.config.adminUrl}/orders/${orderId}`);
    }
  };
  ctx.events.on('order.placed', (p) => notify(p.order_id, 'placed'));
  ctx.events.on('order.confirmed', (p) => notify(p.order_id, 'confirmed'));
  ctx.events.on('order.shipped', (p) => notify(p.order_id, 'shipped'));
  ctx.events.on('order.cancelled', (p) => notify(p.order_id, 'cancelled'));
}
