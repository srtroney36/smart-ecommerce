// Gateway callbacks. The browser returns here (and SSLCommerz also calls the IPN server to server); we confirm the
// payment with the gateway, then send the customer to the storefront's confirmation (or back to checkout).
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../context.ts';
import { bkashConfirm, sslcommerzConfirm } from './service.ts';

export function registerPaymentRoutes(app: FastifyInstance, ctx: Ctx) {
  const back = (orderId: string | null, ok: boolean) => ok && orderId
    ? `${ctx.config.storefrontUrl}/order/${orderId}/confirmed`
    : `${ctx.config.storefrontUrl}/checkout?payment=failed${orderId ? `&order=${orderId}` : ''}`;

  app.post('/store/payments/sslcommerz/return', async (req, reply) => {
    const r = await sslcommerzConfirm(ctx, (req.body ?? {}) as Record<string, string>).catch((e) => {
      ctx.log.error({ error: String(e) }, 'sslcommerz return failed');
      return { ok: false, order_id: null };
    });
    return reply.redirect(back(r.order_id, r.ok), 303);
  });

  // Server to server: answer 200 whatever happened (SSLCommerz retries otherwise), log the rest.
  app.post('/store/payments/sslcommerz/ipn', async (req) => {
    const r = await sslcommerzConfirm(ctx, (req.body ?? {}) as Record<string, string>).catch((e) => {
      ctx.log.error({ error: String(e) }, 'sslcommerz ipn failed');
      return { ok: false };
    });
    return { received: true, ok: r.ok };
  });

  app.get('/store/payments/bkash/callback', async (req, reply) => {
    const q = req.query as { paymentID?: string; status?: string };
    const r = q.paymentID
      ? await bkashConfirm(ctx, q.paymentID, String(q.status ?? '')).catch((e) => {
        ctx.log.error({ error: String(e) }, 'bkash callback failed');
        return { ok: false, order_id: null };
      })
      : { ok: false, order_id: null };
    return reply.redirect(back(r.order_id, r.ok), 303);
  });
}
