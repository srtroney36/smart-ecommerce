// Settings API: every section through one pair of routes, plus what the storefront may read publicly and which
// integrations have their secrets in place.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { badRequest, forbidden } from '../../lib/errors.ts';
import { actorOf, can, parse, requireStaff } from '../../http.ts';
import { COURIER_ADAPTERS } from '../couriers/adapters.ts';
import { providerConfigured } from '../payments/service.ts';
import { isSection, PUBLIC_SECTIONS, SECTION_KEYS } from './schemas.ts';

export function registerSettingsRoutes(app: FastifyInstance, ctx: Ctx) {
  // What is configured on the server (secrets present), so the admin can say "set X on the server" instead of
  // offering a switch that cannot work.
  const integrations = () => {
    const s = ctx.config.secrets;
    return {
      payments: { sslcommerz: providerConfigured(ctx, 'sslcommerz'), bkash: providerConfigured(ctx, 'bkash') },
      couriers: Object.fromEntries(Object.values(COURIER_ADAPTERS).map((a) => [a.id, a.configured(ctx.config)])),
      email: !!s.resendApiKey, sms: !!s.smsApiKey, telegram: !!s.telegramBotToken, google: !!(s.googleClientId && s.googleClientSecret),
      meta_capi: !!s.metaCapiToken,
      channels: { meta: !!(s.metaAppSecret && s.metaVerifyToken && s.metaPageAccessToken), whatsapp: !!(s.whatsappToken && s.whatsappPhoneNumberId) },
      ai: { configured: !!s.ai.apiKey, provider: s.ai.provider, model: s.ai.model ?? null, fallback: !!s.aiFallback },
      storage: ctx.config.s3 ? 's3' : 'local',
      webhooks: {
        meta: `${ctx.config.publicUrl}/webhooks/meta`,
        couriers: ctx.config.internalSecret ? `${ctx.config.publicUrl}/webhooks/couriers/<courier>?token=<INTERNAL_SECRET>` : null,
      },
    };
  };

  app.get('/admin/settings', { preHandler: requireStaff('settings:read') }, async () => {
    const out: Record<string, unknown> = {};
    for (const k of SECTION_KEYS) out[k] = await ctx.settings.get(k);
    return { settings: out, integrations: integrations() };
  });

  app.get('/admin/settings/:section', { preHandler: requireStaff('settings:read') }, async (req) => {
    const { section } = req.params as { section: string };
    if (!isSection(section)) throw badRequest('unknown_section');
    return { [section]: await ctx.settings.get(section) };
  });

  app.post('/admin/settings/:section', { preHandler: requireStaff() }, async (req) => {
    const { section } = req.params as { section: string };
    if (!isSection(section)) throw badRequest('unknown_section');
    // The AI and channel sections belong to whoever runs the AI (ai:write); everything else needs settings:write.
    const needed = section === 'ai' || section === 'channels' ? 'ai:write' : 'settings:write';
    if (!can(req, needed) && !can(req, 'settings:write')) throw forbidden(undefined, { required: needed });
    const patch = parse(z.record(z.string(), z.unknown()), req.body);
    return { [section]: await ctx.settings.update(section, patch, actorOf(req).id) };
  });

  // The storefront's view: only the public sections.
  app.get('/store/settings', async (_req, reply) => {
    const out: Record<string, unknown> = {};
    for (const k of PUBLIC_SECTIONS) out[k] = await ctx.settings.get(k);
    const methods = (out.checkout as { methods: Record<string, boolean> }).methods;
    // A method is offered only when it is switched on AND its gateway is configured.
    (out.checkout as Record<string, unknown>).methods = {
      cod: methods.cod, sslcommerz: methods.sslcommerz && providerConfigured(ctx, 'sslcommerz'), bkash: methods.bkash && providerConfigured(ctx, 'bkash'),
    };
    const channels = await ctx.settings.get('channels');
    out.chat = { enabled: channels.web.enabled, greeting: channels.web.greeting, color: channels.web.color };
    reply.header('Cache-Control', 'public, max-age=60');
    return out;
  });

  app.post('/store/client-errors', async (req) => {
    const b = parse(z.object({ message: z.string().max(2000), digest: z.string().max(200).optional(), path: z.string().max(500).optional(), stack: z.string().max(8000).optional() }), req.body);
    await ctx.db.query('INSERT INTO client_errors (message, digest, path, stack) VALUES ($1, $2, $3, $4)', [b.message, b.digest ?? null, b.path ?? null, b.stack ?? null]);
    return { ok: true };
  });
  app.get('/admin/client-errors', { preHandler: requireStaff('settings:read') }, async () => ({
    errors: (await ctx.db.query('SELECT * FROM client_errors ORDER BY created_at DESC LIMIT 200')).rows,
  }));
  app.post('/admin/client-errors/seen', { preHandler: requireStaff('settings:write') }, async () => {
    await ctx.db.query('UPDATE client_errors SET seen = true WHERE NOT seen');
    return { ok: true };
  });

  app.get('/admin/audit-log', { preHandler: requireStaff('team:read') }, async () => ({
    entries: (await ctx.db.query('SELECT * FROM audit_log ORDER BY at DESC LIMIT 300')).rows,
  }));
}
