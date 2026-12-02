// Links sent to the customer, by SMS to their number and into their chat when the order came from (or was linked to)
// a conversation in the inbox. Both when both are there.
//   tracking   once a courier has the parcel: the storefront's tracking page (and the courier's own)
//   invoice    any time after it's placed: the storefront's invoice page, to view, print or save
import type { Ctx } from '../../context.ts';
import { conflict, notFound } from '../../lib/errors.ts';
import type { Actor } from '../../http.ts';
import { deliverAndRecord } from '../inbox/service.ts';
import { sendSms } from '../notifications/sms.ts';
import { addEvent } from './service.ts';

export type ChannelResult = 'sent' | 'failed' | 'not_set_up' | 'window_closed' | 'none';
export type TrackingResult = { sms: ChannelResult; inbox: ChannelResult; link: string; sent: boolean; message: string };

const COURIER: Record<string, string> = { steadfast: 'Steadfast', redx: 'RedX', pathao: 'Pathao' };

// The storefront's tracking page, opened straight on this order (it looks the order up with the number).
export const trackingLink = (ctx: Ctx, displayId: number, phone: string) =>
  `${ctx.config.storefrontUrl}/order-tracking?order=${displayId}&phone=${encodeURIComponent(phone)}`;
// The storefront's invoice page: the order's id is unguessable, so the link is the key (as the confirmation page's).
export const invoiceLink = (ctx: Ctx, orderId: string) => `${ctx.config.storefrontUrl}/invoice/${orderId}`;

type Order = { id: string; display_id: number; customer_name: string; customer_phone: string; conversation_id: string | null; status: string; total: string };
async function orderFor(ctx: Ctx, orderId: string) {
  const o = (await ctx.db.query<Order>(`SELECT id, display_id, customer_name, customer_phone, conversation_id, status, total FROM orders WHERE id = $1 AND deleted_at IS NULL`, [orderId])).rows[0];
  if (!o) throw notFound('No such order');
  return o;
}

// One message, both ways; the outcome in words, and the order marked sent when either got through.
async function tell(ctx: Ctx, o: Order, m: { sms: string; chat: string; link: string; column: 'tracking_sent_at' | 'invoice_sent_at'; event: string }, actor: Actor): Promise<TrackingResult> {
  const r = await sendSms(ctx, o.customer_phone, m.sms);
  const sms: ChannelResult = r.ok ? 'sent' : r.error === 'not_configured' ? 'not_set_up' : 'failed';
  let inbox: ChannelResult = 'none';
  if (o.conversation_id) {
    try {
      await deliverAndRecord(ctx, o.conversation_id, { messages: [m.chat], images: [], cards: [], chips: [] }, { author: 'staff', staff_id: actor.id });
      inbox = 'sent';
    } catch (e) {
      inbox = (e as { code?: string }).code === 'window_closed' ? 'window_closed' : 'failed';
    }
  }
  const sent = sms === 'sent' || inbox === 'sent';
  await ctx.db.tx(async (tx) => {
    if (sent) await tx.query(`UPDATE orders SET ${m.column} = now() WHERE id = $1`, [o.id]);
    await addEvent(tx, o.id, m.event, { sms, inbox, link: m.link }, actor);
  });
  if (sent) ctx.events.publish('order.updated', { order_id: o.id });
  const words: Record<ChannelResult, string> = {
    sent: 'sent', failed: 'could not be sent', not_set_up: 'not set up (Settings → Notifications)', window_closed: 'chat window closed (24 h)', none: '',
  };
  const parts = [`SMS ${words[sms]}`, ...(inbox !== 'none' ? [`chat ${words[inbox]}`] : [])];
  return { sms, inbox, link: m.link, sent, message: `#${o.display_id}: ${parts.join(', ')}` };
}

export async function sendTrackingLink(ctx: Ctx, orderId: string, actor: Actor): Promise<TrackingResult> {
  const o = await orderFor(ctx, orderId);
  // The parcel with the courier: booked (a consignment) or on its way.
  const parcel = (await ctx.db.query<{ courier: string; consignment_id: string | null; tracking_url: string | null }>(
    `SELECT courier, consignment_id, tracking_url FROM fulfillments WHERE order_id = $1 AND status IN ('packed', 'shipped') AND consignment_id IS NOT NULL
     ORDER BY created_at DESC LIMIT 1`, [orderId])).rows[0];
  if (!parcel) throw conflict('not_booked', 'Book a courier first: there is no consignment to track yet');
  const store = await ctx.settings.get('store');
  const link = trackingLink(ctx, o.display_id, o.customer_phone);
  const courier = COURIER[parcel.courier] ?? parcel.courier;
  return tell(ctx, o, {
    link, column: 'tracking_sent_at', event: 'tracking_sent',
    sms: `${store.name}: your order #${o.display_id} is with ${courier} (ID ${parcel.consignment_id}). Track it: ${link}`,
    chat: [`Your order #${o.display_id} is with ${courier} 🚚`, `Consignment ID: ${parcel.consignment_id}`, `Track it here: ${link}`,
      ...(parcel.tracking_url ? [`${courier}'s own tracking: ${parcel.tracking_url}`] : [])].join('\n'),
  }, actor);
}

export async function sendInvoiceLink(ctx: Ctx, orderId: string, actor: Actor): Promise<TrackingResult> {
  const o = await orderFor(ctx, orderId);
  if (o.status === 'draft') throw conflict('not_placed', 'The order isn\'t placed yet');
  if (o.status === 'cancelled') throw conflict('cancelled', 'The order is cancelled');
  const store = await ctx.settings.get('store');
  const link = invoiceLink(ctx, o.id);
  const total = `৳${Number(o.total).toLocaleString('en-IN')}`;
  return tell(ctx, o, {
    link, column: 'invoice_sent_at', event: 'invoice_sent',
    sms: `${store.name}: the invoice for your order #${o.display_id} (${total}): ${link}`,
    chat: [`Here's the invoice for your order #${o.display_id} 🧾`, `Total: ${total}`, `View, print or save it: ${link}`].join('\n'),
  }, actor);
}
