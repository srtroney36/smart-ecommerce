// Custom pieces: things made for an order that aren't in the catalog (an engraved plaque, a name plate). A light
// log, in Products: a name and a usual price (a photo, a cost, a note if wanted). Added ahead of time, or by the first
// order that has one (an order's custom line is matched to its piece by name, case aside); the order form offers
// them by name. Archiving one keeps its orders' history.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import type { Tx } from '../../db/pool.ts';
import { conflict, notFound } from '../../lib/errors.ts';
import { newId } from '../../lib/ids.ts';
import { actorOf, parse, requireStaff } from '../../http.ts';

type Q = Pick<Tx, 'query'>;

// The piece an order's custom line is: the one of that name, or a new one at the line's price.
export async function customItemFor(db: Q, title: string, price: number, actorId: string | null): Promise<{ id: string; image_url: string | null }> {
  const t = title.trim();
  const found = (await db.query<{ id: string; image_url: string | null }>('SELECT id, image_url FROM custom_items WHERE lower(title) = lower($1) AND archived_at IS NULL', [t])).rows[0];
  if (found) return found;
  const id = newId('customItem');
  await db.query('INSERT INTO custom_items (id, title, price, created_by) VALUES ($1, $2, $3, $4)', [id, t, price, actorId]);
  return { id, image_url: null };
}

const money = z.number().min(0).max(1e9);
const Input = z.object({
  title: z.string().trim().min(1).max(300), price: money.default(0), cost_price: money.nullable().optional(),
  image_url: z.string().trim().max(2000).nullable().optional(), note: z.string().trim().max(2000).nullable().optional(),
});

// The log: each piece with how it's sold (orders not cancelled).
const LIST = `SELECT c.id, c.title, c.price::float AS price, c.cost_price::float AS cost_price, c.image_url, c.note, c.created_at, c.archived_at,
    COALESCE(s.orders, 0) AS orders, COALESCE(s.units, 0) AS units, COALESCE(s.revenue, 0)::float AS revenue, s.last_at, s.last_price::float AS last_price
  FROM custom_items c LEFT JOIN LATERAL (
    SELECT count(DISTINCT o.id)::int AS orders, sum(i.quantity)::int AS units, sum(i.quantity * i.unit_price) AS revenue, max(o.placed_at) AS last_at,
      (array_agg(i.unit_price ORDER BY o.created_at DESC))[1] AS last_price
    FROM order_items i JOIN orders o ON o.id = i.order_id
    WHERE i.custom_item_id = c.id AND o.deleted_at IS NULL AND o.status NOT IN ('draft', 'cancelled')) s ON true`;

export function registerCustomItemRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  app.get('/admin/custom-items', { preHandler: requireStaff('products:read') }, async (req) => {
    const q = parse(z.object({ q: z.string().max(100).optional(), archived: z.enum(['true', 'false']).optional(), limit: z.coerce.number().int().min(1).max(500).default(200) }), req.query);
    const vals: unknown[] = [];
    const where = [q.archived === 'true' ? 'c.archived_at IS NOT NULL' : 'c.archived_at IS NULL'];
    if (q.q) { vals.push(`%${q.q.replace(/[%_]/g, '')}%`); where.push(`c.title ILIKE $${vals.length}`); }
    const rows = (await db.query(`${LIST} WHERE ${where.join(' AND ')} ORDER BY s.last_at DESC NULLS LAST, c.created_at DESC LIMIT ${q.limit}`, vals)).rows;
    return { items: rows };
  });
  app.post('/admin/custom-items', { preHandler: requireStaff('products:write') }, async (req) => {
    const b = parse(Input, req.body);
    const id = newId('customItem');
    const r = await db.query(`INSERT INTO custom_items (id, title, price, cost_price, image_url, note, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
      [id, b.title, b.price, b.cost_price ?? null, b.image_url || null, b.note || null, actorOf(req).id]);
    if (!r.rowCount) throw conflict('exists', `"${b.title}" is already in the log`);
    return { id };
  });
  app.post('/admin/custom-items/:id', { preHandler: requireStaff('products:write') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = parse(Input.partial().extend({ archived: z.boolean().optional() }), req.body);
    const sets: string[] = []; const vals: unknown[] = [id];
    for (const k of ['title', 'price', 'cost_price', 'image_url', 'note'] as const) {
      if (b[k] !== undefined) { vals.push(b[k] === '' ? null : b[k]); sets.push(`${k} = $${vals.length}`); }
    }
    if (b.archived !== undefined) sets.push(`archived_at = ${b.archived ? 'now()' : 'NULL'}`);
    if (!sets.length) return { ok: true };
    const r = await db.query(`UPDATE custom_items SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, vals).catch((e: Error & { code?: string }) => {
      if (e.code === '23505') throw conflict('exists', 'Another piece already has that name');
      throw e;
    });
    if (!r.rowCount) throw notFound('No such custom piece');
    return { ok: true };
  });
}
