// Admin: which couriers are set up, a manual sync; and the courier webhook (status pushes).
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../../context.ts';
import { safeEqual } from '../../lib/crypto.ts';
import { unauthorized } from '../../lib/errors.ts';
import { requireStaff } from '../../http.ts';
import { COURIER_ADAPTERS, isCourier, type CourierState } from './adapters.ts';
import { applyCourierStatus, syncCouriers } from './service.ts';

export function registerCourierRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/admin/couriers', { preHandler: requireStaff('settings:read') }, async () => {
    const s = await ctx.settings.get('couriers');
    return {
      couriers: Object.values(COURIER_ADAPTERS).map((a) => ({
        id: a.id, name: a.name, configured: a.configured(ctx.config), enabled: s.enabled[a.id],
        webhook_url: ctx.config.internalSecret ? `${ctx.config.publicUrl}/webhooks/couriers/${a.id}?token=…` : null,
      })),
      default: s.default,
    };
  });

  app.post('/admin/couriers/sync', { preHandler: requireStaff('orders:write') }, async () => syncCouriers(ctx, { force: true }));

  // Couriers push status changes here: /webhooks/couriers/<courier>?token=<INTERNAL_SECRET>. The body is read for
  // the consignment id and status in any of the shapes the three couriers use; the status is mapped the same way
  // the sync job maps it, so a push and a poll can never disagree.
  app.post('/webhooks/couriers/:courier', async (req) => {
    const { courier } = req.params as { courier: string };
    const token = String((req.query as { token?: string }).token ?? '');
    if (!ctx.config.internalSecret || !safeEqual(token, ctx.config.internalSecret)) throw unauthorized('bad token');
    if (!isCourier(courier)) return { ok: false };
    const b = (req.body ?? {}) as Record<string, unknown>;
    const consignment = String(b.consignment_id ?? b.tracking_id ?? b.tracking_code ?? b.trackingId ?? '');
    if (!consignment) return { ok: false };
    const p = (await ctx.db.query<{ id: string }>('SELECT id FROM fulfillments WHERE courier = $1 AND (consignment_id = $2 OR tracking_code = $2)', [courier, consignment])).rows[0];
    if (!p) return { ok: false };
    // Ask the courier rather than trusting the pushed words: one source of truth for the mapping.
    const s = await COURIER_ADAPTERS[courier].status(ctx.config, consignment, ctx.fetch).catch(() => null);
    if (s) await applyCourierStatus(ctx, p.id, s.state as CourierState, s.raw_status);
    return { ok: true };
  });
}
