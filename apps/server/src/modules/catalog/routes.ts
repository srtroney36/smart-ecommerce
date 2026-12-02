import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { notFound } from '../../lib/errors.ts';
import { newId } from '../../lib/ids.ts';
import { actorOf, parse, qBool, qInt, qList, requireStaff } from '../../http.ts';
import { BrandInput, CategoryInput, CollectionInput, ProductInput, ProductPatch } from './schemas.ts';
import { codesTaken, newBarcodes } from './codes.ts';
import { COLUMNS, exportCsv, importCsv, toCsv, type ImportResult } from './transfer.ts';
import {
  createProduct, deleteProduct, getProduct, getProductByHandle, listProducts, publicProduct, uniqueHandle, updateProduct,
} from './service.ts';

const ListQuery = z.object({
  q: z.string().max(100).optional(), status: z.enum(['draft', 'published', 'archived']).optional(),
  category: z.string().max(100).optional(), collection: z.string().max(100).optional(), brand: z.string().max(100).optional(),
  ids: qList, in_stock: qBool, featured: qBool,
  min_price: z.coerce.number().min(0).optional(), max_price: z.coerce.number().min(0).optional(),
  sort: z.enum(['newest', 'price_asc', 'price_desc', 'title', 'featured']).optional(), stock: z.enum(['low', 'out']).optional(),
  limit: qInt(24, 1, 100), offset: qInt(0, 0, 100000),
});

type Taxonomy = { table: 'categories' | 'collections' | 'brands'; path: string; schema: z.ZodTypeAny; nameCol: 'name' | 'title'; order: string };
const TAXONOMIES: Taxonomy[] = [
  { table: 'categories', path: 'categories', schema: CategoryInput, nameCol: 'name', order: 'position, name' },
  { table: 'collections', path: 'collections', schema: CollectionInput, nameCol: 'title', order: 'position, title' },
  { table: 'brands', path: 'brands', schema: BrandInput, nameCol: 'name', order: 'position, name' },
];

export function registerCatalogRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  // ----- admin: products -----
  app.get('/admin/products', { preHandler: requireStaff('products:read') }, async (req) => listProducts(db, parse(ListQuery, req.query)));

  // The products page's tabs and buttons: how many in each status, short of stock, and in each organiser.
  app.get('/admin/products/summary', { preHandler: requireStaff('products:read') }, async () => {
    const n = async (sql: string) => (await db.query<{ n: number }>(sql)).rows[0].n;
    const [status, low, out] = await Promise.all([
      db.query<{ status: string; n: number }>(`SELECT status, count(*)::int AS n FROM products WHERE deleted_at IS NULL GROUP BY status`),
      listProducts(db, { stock: 'low', limit: 1, offset: 0 }), listProducts(db, { stock: 'out', limit: 1, offset: 0 }),
    ]);
    const by = Object.fromEntries(status.rows.map((r) => [r.status, r.n]));
    return {
      status: { all: status.rows.reduce((a, r) => a + r.n, 0), published: by.published ?? 0, draft: by.draft ?? 0, archived: by.archived ?? 0 },
      stock: { low: low.count, out: out.count },
      taxonomy: { categories: await n('SELECT count(*)::int AS n FROM categories'), collections: await n('SELECT count(*)::int AS n FROM collections'), brands: await n('SELECT count(*)::int AS n FROM brands') },
      custom: await n('SELECT count(*)::int AS n FROM custom_items WHERE archived_at IS NULL'),
    };
  });

  // A spreadsheet of every product (one row per variant), and one read back in: looked at first (apply: false, nothing
  // changes), then imported (apply: true, all of it or, with any error, none of it).
  app.get('/admin/products/export.csv', { preHandler: requireStaff('products:read') }, async (_req, reply) => {
    const r = await exportCsv(db);
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="products-${new Date().toISOString().slice(0, 10)}.csv"`);
    return r.csv;
  });
  app.get('/admin/products/import-template.csv', { preHandler: requireStaff('products:read') }, async (_req, reply) => {
    reply.header('Content-Type', 'text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="products-template.csv"');
    const blank = (o: Record<string, string>) => COLUMNS.map((c) => o[c] ?? '');
    return toCsv([[...COLUMNS],
      blank({ Handle: 'clay-mug', Title: 'Clay Mug', Status: 'published', Description: 'Hand-thrown stoneware.', Categories: 'Kitchen', Brand: 'Studio Mati', Price: '450', Cost: '180', 'Track stock': 'yes', Stock: '12' }),
      blank({ Handle: 'linen-kurta', Title: 'Linen Kurta', Status: 'draft', Categories: 'Clothing', 'Option 1': 'Size', 'Value 1': 'M', 'Option 2': 'Colour', 'Value 2': 'Navy', Price: '2200', Cost: '900', Stock: '4' }),
      blank({ Handle: 'linen-kurta', Title: 'Linen Kurta', 'Option 1': 'Size', 'Value 1': 'L', 'Option 2': 'Colour', 'Value 2': 'Navy', Price: '2200', Cost: '900', Stock: '3' })]);
  });
  app.post('/admin/products/import', { preHandler: requireStaff('products:write'), bodyLimit: 12 * 1024 * 1024 }, async (req) => {
    const b = parse(z.object({ csv: z.string().min(1).max(10_000_000), apply: z.boolean().default(false) }), req.body);
    class Look extends Error { r: ImportResult; constructor(r: ImportResult) { super('look'); this.r = r; } }
    try {
      const r = await db.tx(async (tx) => {
        const x = await importCsv(tx, b.csv, actorOf(req).id);
        if (!b.apply || x.errors.length) throw new Look(x);
        return x;
      });
      return { ...r, applied: true };
    } catch (e) {
      if (e instanceof Look) return { ...e.r, applied: false };
      throw e;
    }
  });

  // As you type: SKUs and barcodes another product already uses (and who).
  app.post('/admin/products/codes/check', { preHandler: requireStaff('products:read') }, async (req) => {
    const b = parse(z.object({ product_id: z.string().nullable().optional(), skus: z.array(z.string().trim().min(1).max(80)).max(200).default([]),
      barcodes: z.array(z.string().trim().min(1).max(80)).max(200).default([]) }), req.body);
    return codesTaken(db, b.product_id ?? null, b.skus, b.barcodes);
  });
  // New barcodes (EAN-13, in-store range), unused.
  app.post('/admin/products/barcodes', { preHandler: requireStaff('products:write') }, async (req) => {
    const b = parse(z.object({ count: z.number().int().min(1).max(200).default(1) }), req.body ?? {});
    return { barcodes: await newBarcodes(db, b.count) };
  });

  app.get('/admin/products/:id', { preHandler: requireStaff('products:read') }, async (req) => {
    const p = await getProduct(db, (req.params as { id: string }).id);
    if (!p) throw notFound('No such product');
    return { product: p };
  });

  app.post('/admin/products', { preHandler: requireStaff('products:write') }, async (req) => {
    const b = parse(ProductInput, req.body);
    const id = await db.tx((tx) => createProduct(tx, b, actorOf(req).id));
    return { product: await getProduct(db, id) };
  });

  app.post('/admin/products/:id', { preHandler: requireStaff('products:write') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = parse(ProductPatch, req.body);
    await db.tx((tx) => updateProduct(tx, id, b, actorOf(req).id));
    return { product: await getProduct(db, id) };
  });

  app.delete('/admin/products/:id', { preHandler: requireStaff('products:delete') }, async (req) => {
    await db.tx((tx) => deleteProduct(tx, (req.params as { id: string }).id));
    return { ok: true };
  });

  // ----- admin + store: categories, collections, brands -----
  for (const t of TAXONOMIES) {
    app.get(`/admin/${t.path}`, { preHandler: requireStaff('products:read') }, async () => ({
      [t.path]: (await db.query(`SELECT x.*, (SELECT count(*)::int FROM products p WHERE p.deleted_at IS NULL AND ${
        t.table === 'categories' ? 'EXISTS (SELECT 1 FROM product_categories pc WHERE pc.product_id = p.id AND pc.category_id = x.id)'
          : t.table === 'collections' ? 'p.collection_id = x.id' : 'p.brand_id = x.id'}) AS product_count FROM ${t.table} x ORDER BY ${t.order}`)).rows,
    }));

    app.post(`/admin/${t.path}`, { preHandler: requireStaff('products:write') }, async (req) => {
      const b = parse(t.schema, req.body) as Record<string, unknown>;
      const id = newId(t.table === 'categories' ? 'category' : t.table === 'collections' ? 'collection' : 'brand');
      await db.tx(async (tx) => {
        const handle = await uniqueHandle(tx, t.table, String(b.handle ?? b[t.nameCol]));
        const cols = Object.keys(b).filter((k) => k !== 'handle');
        await tx.query(`INSERT INTO ${t.table} (id, handle, ${cols.join(', ')}) VALUES ($1, $2, ${cols.map((_, i) => `$${i + 3}`).join(', ')})`,
          [id, handle, ...cols.map((c) => b[c] ?? null)]);
      });
      return { id };
    });

    app.post(`/admin/${t.path}/:id`, { preHandler: requireStaff('products:write') }, async (req) => {
      const { id } = req.params as { id: string };
      const b = parse((t.schema as z.AnyZodObject).partial(), req.body) as Record<string, unknown>;
      await db.tx(async (tx) => {
        if (t.table === 'categories' && b.parent_id === id) throw notFound('A category cannot be its own parent');
        if (b.handle) b.handle = await uniqueHandle(tx, t.table, String(b.handle), id);
        const cols = Object.keys(b);
        if (!cols.length) return;
        const r = await tx.query(`UPDATE ${t.table} SET ${cols.map((c, i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [id, ...cols.map((c) => b[c] ?? null)]);
        if (!r.rowCount) throw notFound();
      });
      return { ok: true };
    });

    app.delete(`/admin/${t.path}/:id`, { preHandler: requireStaff('products:delete') }, async (req) => {
      const r = await db.query(`DELETE FROM ${t.table} WHERE id = $1`, [(req.params as { id: string }).id]);
      if (!r.rowCount) throw notFound();
      return { ok: true };
    });

    // Store: only what is live.
    app.get(`/store/${t.path}`, async () => ({
      [t.path]: (await db.query(`SELECT id, handle, ${t.table === 'brands' ? 'name, logo_url, description, website'
        : t.table === 'collections' ? 'title, description, image_url' : 'name, parent_id, description, image_url'} FROM ${t.table}
        ${t.table === 'categories' ? 'WHERE is_active' : ''} ORDER BY ${t.order}`)).rows,
    }));

    app.get(`/store/${t.path}/:handle`, async (req) => {
      const r = await db.query(`SELECT * FROM ${t.table} WHERE handle = $1 ${t.table === 'categories' ? 'AND is_active' : ''}`, [(req.params as { handle: string }).handle]);
      if (!r.rows[0]) throw notFound();
      return { [t.path.replace(/ies$/, 'y').replace(/s$/, '')]: r.rows[0] };
    });
  }

  // ----- store: products -----
  app.get('/store/products', async (req, reply) => {
    const q = parse(ListQuery.omit({ status: true, stock: true }), req.query);
    const r = await listProducts(db, { ...q, status: 'published' });
    reply.header('Cache-Control', 'public, max-age=30');
    return { ...r, products: r.products.map(publicProduct) };
  });

  app.get('/store/products/:handle', async (req) => {
    const p = await getProductByHandle(db, (req.params as { handle: string }).handle);
    if (!p) throw notFound('No such product');
    // Related: same category first, then same collection; never itself.
    const related = await db.query<{ id: string }>(`SELECT p2.id FROM products p2 WHERE p2.status = 'published' AND p2.deleted_at IS NULL AND p2.id <> $1
      AND (EXISTS (SELECT 1 FROM product_categories a JOIN product_categories b ON a.category_id = b.category_id WHERE a.product_id = $1 AND b.product_id = p2.id)
        OR p2.collection_id = (SELECT collection_id FROM products WHERE id = $1)) ORDER BY p2.is_featured DESC, p2.created_at DESC LIMIT 8`, [p.id]);
    const rel = related.rows.length ? (await listProducts(db, { ids: related.rows.map((r) => r.id), status: 'published', limit: 8, offset: 0 })).products : [];
    return { product: publicProduct(p), related: rel.map(publicProduct) };
  });
}
