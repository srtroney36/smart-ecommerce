// Builds the HTTP server: plugins, who-is-calling, errors, rate limits, and every module's routes.
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { Ctx } from './context.ts';
import { AppError } from './lib/errors.ts';
import { registerStaffRoutes, staffFromRequest } from './auth/staff.ts';
import { customerFromRequest, registerCustomerAuthRoutes } from './modules/customers/auth.ts';
import { registerCatalogRoutes } from './modules/catalog/routes.ts';
import { registerCustomItemRoutes } from './modules/catalog/custom.ts';
import { registerInventoryRoutes } from './modules/inventory/routes.ts';
import { registerCustomerRoutes } from './modules/customers/routes.ts';
import { registerCommerceRoutes } from './modules/commerce/routes.ts';
import { registerOrderRoutes } from './modules/orders/routes.ts';
import { registerPaymentRoutes } from './modules/payments/routes.ts';
import { registerCourierRoutes } from './modules/couriers/routes.ts';
import { registerSettingsRoutes } from './modules/settings/routes.ts';
import { registerContentRoutes } from './modules/content/routes.ts';
import { registerMediaRoutes } from './modules/media/routes.ts';
import { registerAccountingRoutes } from './modules/accounting/routes.ts';
import { registerInsightsRoutes } from './modules/insights/routes.ts';
import { registerInboxRoutes } from './modules/inbox/routes.ts';
import { registerChannelWebhooks } from './modules/inbox/webhooks.ts';
import { registerWebchatRoutes } from './modules/inbox/webchat.ts';
import { registerAiRoutes } from './modules/ai/routes.ts';
import { registerLiveRoutes } from './modules/live.ts';
import { startAgent } from './modules/ai/agent.ts';
import { registerNotificationHandlers } from './modules/notifications/handlers.ts';

// Small in-memory limiter for the endpoints people (or bots) can hammer: sign-in, OTP, checkout, chat.
const LIMITS: Record<string, { max: number; windowMs: number }> = {
  login: { max: 10, windowMs: 60_000 },
  otp: { max: 5, windowMs: 10 * 60_000 },
  checkout: { max: 20, windowMs: 60_000 },
  chat: { max: 30, windowMs: 60_000 },
  review: { max: 5, windowMs: 60 * 60_000 },
};

export async function buildApp(ctx: Ctx, opts: { logger?: boolean; startBackground?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: true, bodyLimit: 2 * 1024 * 1024 });

  await app.register(cookie, { secret: ctx.config.cookieSecret });
  await app.register(cors, {
    origin: (origin, cb) => cb(null, !origin || ctx.config.corsOrigins.includes(origin)),
    credentials: true,
  });
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024, files: 10 } });

  // Meta signs the raw body of its webhooks: keep it for those routes.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    (req as FastifyRequest & { rawBody?: Buffer }).rawBody = body as Buffer;
    if (!(body as Buffer).length) return done(null, {});
    try { done(null, JSON.parse((body as Buffer).toString('utf8'))); } catch { done(new AppError(400, 'invalid_json', 'The body is not valid JSON'), undefined); }
  });
  // Payment gateways post their callbacks as forms.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });

  app.decorateRequest('staff', null);
  app.decorateRequest('customer', null);
  app.addHook('onRequest', async (req) => {
    if (req.url.startsWith('/admin/')) req.staff = await staffFromRequest(ctx, req);
    else if (req.url.startsWith('/store/')) req.customer = await customerFromRequest(ctx, req);
  });

  const hits = new Map<string, number[]>();
  app.addHook('preHandler', async (req) => {
    const name = (req.routeOptions.config as { rateLimit?: string } | undefined)?.rateLimit;
    if (!name || ctx.config.env === 'test') return;
    const l = LIMITS[name];
    const key = `${name}:${req.ip}`;
    const now = Date.now();
    const list = (hits.get(key) ?? []).filter((t) => now - t < l.windowMs);
    if (list.length >= l.max) throw new AppError(429, 'rate_limited', 'Too many attempts. Please wait a little and try again.');
    list.push(now);
    hits.set(key, list);
    if (hits.size > 50_000) hits.clear();
  });

  app.setErrorHandler((err: Error, req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.status).send({ error: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.status(status).send({ error: (err as { code?: string }).code?.toLowerCase() ?? 'bad_request', message: err.message });
    }
    ctx.log.error({ url: req.url, method: req.method, error: String(err?.stack ?? err) }, 'request failed');
    return reply.status(500).send({ error: 'server_error', message: 'Something went wrong on our side' });
  });
  // The admin panel can be served by this server (ADMIN_DIST = the admin's build folder), so the panel and its API
  // share one origin and the session cookie never crosses sites. Any GET that is not an API path gets the app.
  const adminDist = process.env.ADMIN_DIST ? resolve(process.env.ADMIN_DIST) : null;
  if (adminDist && existsSync(join(adminDist, 'index.html'))) {
    await app.register(fastifyStatic, { root: adminDist, prefix: '/', wildcard: false, decorateReply: true, maxAge: '1h' });
  }
  const API_PREFIX = /^\/(admin|store|webhooks|uploads|health)(\/|$|\?)/;
  app.setNotFoundHandler((req, reply) => {
    if (adminDist && req.method === 'GET' && !API_PREFIX.test(req.url)) return reply.header('Cache-Control', 'no-cache').sendFile('index.html', adminDist);
    return reply.status(404).send({ error: 'not_found', message: `No route ${req.method} ${req.url.split('?')[0]}` });
  });

  app.get('/health', async () => {
    await ctx.db.query('SELECT 1');
    return { ok: true };
  });

  registerStaffRoutes(app, ctx);
  registerCustomerAuthRoutes(app, ctx);
  registerSettingsRoutes(app, ctx);
  registerMediaRoutes(app, ctx);
  registerCatalogRoutes(app, ctx);
  registerCustomItemRoutes(app, ctx);
  registerInventoryRoutes(app, ctx);
  registerCustomerRoutes(app, ctx);
  registerCommerceRoutes(app, ctx);
  registerOrderRoutes(app, ctx);
  registerPaymentRoutes(app, ctx);
  registerCourierRoutes(app, ctx);
  registerContentRoutes(app, ctx);
  registerAccountingRoutes(app, ctx);
  registerInsightsRoutes(app, ctx);
  registerInboxRoutes(app, ctx);
  registerWebchatRoutes(app, ctx);
  registerChannelWebhooks(app, ctx);
  registerAiRoutes(app, ctx);
  registerLiveRoutes(app, ctx);

  registerNotificationHandlers(ctx);
  startAgent(ctx);
  if (opts.startBackground) {
    const { startJobs } = await import('./jobs.ts');
    const stop = startJobs(ctx);
    app.addHook('onClose', async () => stop());
  }
  app.addHook('onClose', async () => { await ctx.events.drain(); });
  return app;
}
