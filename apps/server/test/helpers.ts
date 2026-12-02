// A whole server in the test process: PGlite (in memory), every migration, the real routes, and a fake fetch for
// anything that would leave the machine (couriers, gateways, Meta, the AI provider).
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { buildApp } from '../src/app.ts';
import { ensureSystemRoles } from '../src/auth/staff.ts';
import { loadConfig } from '../src/config.ts';
import { createContext, type Ctx } from '../src/context.ts';
import { migrate } from '../src/db/migrate.ts';
import { pgliteDb } from '../src/db/pool.ts';

process.env.AI_AUTORUN = 'false';

export type FakeRoute = (url: string, init: RequestInit) => Response | null | Promise<Response | null>;

export type TestApp = {
  app: FastifyInstance; ctx: Ctx; cookie: string; routes: FakeRoute[]; calls: { url: string; body: unknown }[];
  admin: (method: string, url: string, body?: unknown) => Promise<LightMyRequestResponse>;
  store: (method: string, url: string, body?: unknown, headers?: Record<string, string>) => Promise<LightMyRequestResponse>;
  close: () => Promise<void>;
};

export const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export async function testApp(env: Record<string, string> = {}): Promise<TestApp> {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries({ NODE_ENV: 'test', PUBLIC_URL: 'http://api.test', STOREFRONT_URL: 'http://shop.test', ADMIN_URL: 'http://admin.test', ...env })) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
  const config = loadConfig();
  for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  const db = await pgliteDb();
  await migrate(db);
  await db.tx((tx) => ensureSystemRoles(tx));
  const routes: FakeRoute[] = [];
  const calls: { url: string; body: unknown }[] = [];
  const fakeFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const bodyText = typeof init.body === 'string' ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : '';
    let body: unknown = bodyText;
    try { body = JSON.parse(bodyText); } catch { /* form or empty */ }
    calls.push({ url, body });
    for (const r of routes) {
      const res = await r(url, init);
      if (res) return res;
    }
    return json(404, { error: `no fake for ${url}` });
  }) as typeof fetch;
  const ctx = createContext(db, config, { fetch: fakeFetch, log: { info: () => {}, warn: () => {}, error: (o, m) => console.error(m, o) } });
  const app = await buildApp(ctx);
  const setup = await app.inject({ method: 'POST', url: '/admin/auth/setup', payload: { email: 'owner@shop.test', name: 'Owner', password: 'password123' } });
  const raw = setup.headers['set-cookie'];
  const cookie = (Array.isArray(raw) ? raw[0] : String(raw)).split(';')[0];
  return {
    app, ctx, cookie, routes, calls,
    admin: (method, url, body) => app.inject({ method: method as 'GET', url, payload: body as object, headers: { cookie } }),
    store: (method, url, body, headers = {}) => app.inject({ method: method as 'GET', url, payload: body as object, headers }),
    close: async () => { await app.close(); await db.close(); },
  };
}

export async function seedProduct(t: TestApp, o: { title?: string; price?: number; cost?: number; stock?: number; made_to_order?: boolean; allow_backorder?: boolean; variants?: { title: string; price: number; stock: number }[] } = {}) {
  const title = o.title ?? 'Clay Vase';
  const res = await t.admin('POST', '/admin/products', {
    title, status: 'published', is_made_to_order: o.made_to_order ?? false,
    options: o.variants ? [{ title: 'Size', values: o.variants.map((v) => v.title) }] : [],
    variants: o.variants
      ? o.variants.map((v) => ({ title: v.title, options: { Size: v.title }, price: v.price, cost_price: o.cost ?? 100, initial_stock: v.stock }))
      : [{ title: 'Default', price: o.price ?? 1000, cost_price: o.cost ?? 400, initial_stock: o.stock ?? 10, manage_inventory: !o.made_to_order, allow_backorder: o.allow_backorder ?? false }],
  });
  if (res.statusCode !== 200) throw new Error(`seed product failed: ${res.body}`);
  return res.json().product as { id: string; handle: string; variants: { id: string; title: string; price: number }[] };
}

export const body = <T = Record<string, unknown>>(r: LightMyRequestResponse): T => {
  if (r.statusCode >= 400) throw new Error(`HTTP ${r.statusCode}: ${r.body}`);
  return r.json() as T;
};

// Edit order as the Edit order window does it: the whole order as it should be, with a change made to it.
type Whole = { customer: { name: string; phone: string; alt_phone: string | null }; shipping: { address: string; area: string | null; district: string };
  items: { variant_id: string | null; quantity: number; unit_price: number; title?: string }[]; shipping_total: number; discount_total: number; billing?: unknown };
export async function editOrder(t: TestApp, id: string, change: (o: Whole) => Whole) {
  const o = body<{ order: Record<string, any> }>(await t.admin('GET', `/admin/orders/${id}`)).order;
  const whole: Whole = {
    customer: { name: o.customer_name, phone: o.customer_phone, alt_phone: o.customer_alt_phone },
    shipping: { address: o.shipping_address, area: o.shipping_area, district: o.shipping_district },
    items: o.items.map((i: Record<string, any>) => ({ variant_id: i.variant_id, quantity: i.quantity, unit_price: Number(i.unit_price), ...(i.variant_id ? {} : { title: i.title }) })),
    shipping_total: Number(o.shipping_total), discount_total: Number(o.discount_total),
  };
  return t.admin('POST', `/admin/orders/${id}/update`, change(whole));
}
