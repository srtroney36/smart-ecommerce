// Send the customer their tracking link once a courier has the parcel: by SMS to their number, and into their chat
// when the order came from (or was linked to) a conversation in the inbox. Both when both are there.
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

export async function sendTrackingLink(ctx: Ctx, orderId: string, actor: Actor): Promise<TrackingResult> {
  const o = (await ctx.db.query<{ id: string; display_id: number; customer_name: string; customer_phone: string; conversation_id: string | null; status: string }>(
    `SELECT id, display_id, customer_name, customer_phone, conversation_id, status FROM orders WHERE id = $1 AND deleted_at IS NULL`, [orderId])).rows[0];
  if (!o) throw notFound('No such order');
  // The parcel with the courier: booked (a consignment) or on its way.
  const parcel = (await ctx.db.query<{ courier: string; consignment_id: string | null; tracking_url: string | null }>(
    `SELECT courier, consignment_id, tracking_url FROM fulfillments WHERE order_id = $1 AND status IN ('packed', 'shipped') AND consignment_id IS NOT NULL
     ORDER BY created_at DESC LIMIT 1`, [orderId])).rows[0];
  if (!parcel) throw conflict('not_booked', 'Book a courier first: there is no consignment to track yet');

  const store = await ctx.settings.get('store');
  const link = trackingLink(ctx, o.display_id, o.customer_phone);
  const courier = COURIER[parcel.courier] ?? parcel.courier;
  const sms = `${store.name}: your order #${o.display_id} is with ${courier} (ID ${parcel.consignment_id}). Track it: ${link}`;
  const chat = [`Your order #${o.display_id} is with ${courier} 🚚`, `Consignment ID: ${parcel.consignment_id}`, `Track it here: ${link}`,
    ...(parcel.tracking_url ? [`${courier}'s own tracking: ${parcel.tracking_url}`] : [])].join('\n');

  const r = await sendSms(ctx, o.customer_phone, sms);
  const smsResult: ChannelResult = r.ok ? 'sent' : r.error === 'not_configured' ? 'not_set_up' : 'failed';

  let inbox: ChannelResult = 'none';
  if (o.conversation_id) {
    try {
      await deliverAndRecord(ctx, o.conversation_id, { messages: [chat], images: [], cards: [], chips: [] }, { author: 'staff', staff_id: actor.id });
      inbox = 'sent';
    } catch (e) {
      inbox = (e as { code?: string }).code === 'window_closed' ? 'window_closed' : 'failed';
    }
  }

  const sent = smsResult === 'sent' || inbox === 'sent';
  await ctx.db.tx(async (tx) => {
    if (sent) await tx.query('UPDATE orders SET tracking_sent_at = now() WHERE id = $1', [orderId]);
    await addEvent(tx, orderId, 'tracking_sent', { sms: smsResult, inbox, link }, actor);
  });
  if (sent) ctx.events.publish('order.updated', { order_id: orderId });

  const words: Record<ChannelResult, string> = {
    sent: 'sent', failed: 'could not be sent', not_set_up: 'not set up (Settings → Notifications)', window_closed: 'chat window closed (24 h)', none: '',
  };
  const parts = [`SMS ${words[smsResult]}`, ...(inbox !== 'none' ? [`chat ${words[inbox]}`] : [])];
  return { sms: smsResult, inbox, link, sent, message: `#${o.display_id}: ${parts.join(', ')}` };
}
