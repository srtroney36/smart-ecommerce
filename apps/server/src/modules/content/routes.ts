// Storefront content: the homepage builder, the blog, editable pages, and product reviews (moderated).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { badRequest, notFound } from '../../lib/errors.ts';
import { newId, slugify } from '../../lib/ids.ts';
import { normalizePhone } from '../../lib/phone.ts';
import { parse, qInt, requireStaff } from '../../http.ts';
import { listProducts, publicProduct } from '../catalog/service.ts';
import { ensureDefaultPages } from './default-pages.ts';

const SECTION_TYPES = ['hero_carousel', 'featured_categories', 'product_showcase', 'brand_showcase', 'review_showcase', 'banner', 'rich_text'] as const;
const Section = z.object({
  title: z.string().trim().min(1).max(120), type: z.enum(SECTION_TYPES), layout: z.string().max(40).default('default'),
  is_enabled: z.boolean().default(true), position: z.number().int().optional(),
  // product_showcase: { source: newest|featured|collection|category|brand|ids, ref, ids, limit, heading, subheading, cta_label, cta_link }
  // featured_categories: { category_ids }, banner: { image_url, mobile_image_url, link, heading }, rich_text: { markdown }
  settings: z.record(z.string(), z.unknown()).default({}),
});
const Slide = z.object({
  image_url: z.string().trim().min(1).max(2000), mobile_image_url: z.string().max(2000).nullable().optional(), heading: z.string().max(200).nullable().optional(),
  subheading: z.string().max(300).nullable().optional(), cta_label: z.string().max(60).nullable().optional(), cta_link: z.string().max(500).nullable().optional(),
});
const Post = z.object({
  title: z.string().trim().min(1).max(200), slug: z.string().trim().max(120).optional(), excerpt: z.string().max(500).nullable().optional(),
  content: z.string().max(200_000).default(''), cover_image: z.string().max(2000).nullable().optional(), author_name: z.string().max(100).nullable().optional(),
  status: z.enum(['draft', 'published']).default('draft'), published_at: z.coerce.date().nullable().optional(), category_ids: z.array(z.string()).max(10).default([]),
  seo_title: z.string().max(200).nullable().optional(), seo_description: z.string().max(500).nullable().optional(),
});
const FOOTER_GROUPS = ['information', 'support', 'consumer_policy'] as const;
const Page = z.object({
  slug: z.string().trim().min(1).max(80).regex(/^[a-z0-9-]+$/), title: z.string().trim().min(1).max(200), content: z.string().max(200_000).default(''),
  is_published: z.boolean().default(true), show_in_footer: z.boolean().default(true),
  footer_group: z.enum(FOOTER_GROUPS).default('information'),
  position: z.number().int().default(0), seo_description: z.string().max(500).nullable().optional(),
});
const ReviewIn = z.object({
  author_name: z.string().trim().min(1).max(80), rating: z.number().int().min(1).max(5), title: z.string().trim().max(150).optional(),
  content: z.string().trim().min(3).max(3000), images: z.array(z.string().max(2000)).max(4).default([]), phone: z.string().max(30).optional(),
});

export function registerContentRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const R = { preHandler: requireStaff('content:read') };
  const W = { preHandler: requireStaff('content:write') };
  const pid = (req: { params: unknown }) => (req.params as { id: string }).id;

  // ----- homepage -----
  app.get('/admin/homepage', R, async () => ({
    sections: (await db.query(`SELECT s.*, COALESCE((SELECT json_agg(sl ORDER BY sl.position) FROM home_slides sl WHERE sl.section_id = s.id), '[]') AS slides
      FROM home_sections s ORDER BY s.position`)).rows,
  }));
  app.post('/admin/homepage/sections', W, async (req) => {
    const b = parse(Section, req.body);
    const id = newId('section');
    await db.query(`INSERT INTO home_sections (id, title, type, layout, is_enabled, settings, position) VALUES ($1, $2, $3, $4, $5, $6,
      COALESCE($7, (SELECT COALESCE(max(position) + 1, 0) FROM home_sections)))`, [id, b.title, b.type, b.layout, b.is_enabled, JSON.stringify(b.settings), b.position ?? null]);
    return { id };
  });
  app.post('/admin/homepage/sections/:id', W, async (req) => {
    const b = parse(Section, req.body);
    await db.query(`UPDATE home_sections SET title = $2, type = $3, layout = $4, is_enabled = $5, settings = $6, updated_at = now() WHERE id = $1`,
      [pid(req), b.title, b.type, b.layout, b.is_enabled, JSON.stringify(b.settings)]);
    return { ok: true };
  });
  app.delete('/admin/homepage/sections/:id', W, async (req) => { await db.query('DELETE FROM home_sections WHERE id = $1', [pid(req)]); return { ok: true }; });
  app.post('/admin/homepage/reorder', W, async (req) => {
    const { ids } = parse(z.object({ ids: z.array(z.string()).max(100) }), req.body);
    await db.tx(async (tx) => { for (const [i, id] of ids.entries()) await tx.query('UPDATE home_sections SET position = $2 WHERE id = $1', [id, i]); });
    return { ok: true };
  });
  app.post('/admin/homepage/sections/:id/slides', W, async (req) => {
    const b = parse(z.object({ slides: z.array(Slide).max(20) }), req.body);
    await db.tx(async (tx) => {
      await tx.query('DELETE FROM home_slides WHERE section_id = $1', [pid(req)]);
      for (const [i, s] of b.slides.entries()) {
        await tx.query(`INSERT INTO home_slides (id, section_id, image_url, mobile_image_url, heading, subheading, cta_label, cta_link, position) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [newId('slide'), pid(req), s.image_url, s.mobile_image_url ?? null, s.heading ?? null, s.subheading ?? null, s.cta_label ?? null, s.cta_link ?? null, i]);
      }
    });
    return { ok: true };
  });

  // The storefront homepage: every enabled section with its content resolved, in one request.
  app.get('/store/homepage', async (_req, reply) => {
    const sections = (await db.query<{ id: string; type: string; settings: Record<string, unknown> }>(`SELECT s.id, s.title, s.type, s.layout, s.settings,
      COALESCE((SELECT json_agg(sl ORDER BY sl.position) FROM home_slides sl WHERE sl.section_id = s.id), '[]') AS slides
      FROM home_sections s WHERE s.is_enabled ORDER BY s.position`)).rows;
    const out = [];
    for (const s of sections) {
      const st = s.settings as { source?: string; ref?: string; ids?: string[]; limit?: number; category_ids?: string[]; brand_ids?: string[] };
      const extra: Record<string, unknown> = {};
      if (s.type === 'product_showcase') {
        const limit = Math.min(24, Math.max(1, Number(st.limit ?? 8)));
        const src = st.source ?? 'newest';
        const r = await listProducts(db, {
          status: 'published', limit, offset: 0, sort: src === 'featured' ? 'featured' : 'newest', featured: src === 'featured' || undefined,
          collection: src === 'collection' ? st.ref : undefined, category: src === 'category' ? st.ref : undefined, brand: src === 'brand' ? st.ref : undefined,
          ids: src === 'ids' ? st.ids : undefined,
        });
        extra.products = r.products.map(publicProduct);
      } else if (s.type === 'featured_categories') {
        extra.categories = (await db.query(`SELECT id, name, handle, image_url FROM categories WHERE is_active ${st.category_ids?.length ? 'AND id = ANY($1)' : 'AND parent_id IS NULL'} ORDER BY position LIMIT 24`,
          st.category_ids?.length ? [st.category_ids] : [])).rows;
      } else if (s.type === 'brand_showcase') {
        extra.brands = (await db.query(`SELECT id, name, handle, logo_url FROM brands ${st.brand_ids?.length ? 'WHERE id = ANY($1)' : ''} ORDER BY position LIMIT 30`,
          st.brand_ids?.length ? [st.brand_ids] : [])).rows;
      } else if (s.type === 'review_showcase') {
        extra.reviews = (await db.query(`SELECT r.id, r.author_name, r.rating, r.title, r.content, r.images, r.is_verified_buyer, r.created_at, p.title AS product_title, p.handle AS product_handle, p.thumbnail
          FROM product_reviews r JOIN products p ON p.id = r.product_id WHERE r.status = 'approved' AND r.rating >= 4 ORDER BY r.created_at DESC LIMIT ${Math.min(20, Number(st.limit ?? 8))}`)).rows;
      }
      out.push({ ...s, ...extra });
    }
    reply.header('Cache-Control', 'public, max-age=30');
    return { sections: out };
  });

  // ----- blog -----
  app.get('/admin/blog/posts', R, async () => ({ posts: (await db.query('SELECT id, title, slug, status, published_at, author_name, cover_image, updated_at FROM blog_posts ORDER BY updated_at DESC')).rows }));
  app.get('/admin/blog/posts/:id', R, async (req) => {
    const p = (await db.query('SELECT * FROM blog_posts WHERE id = $1', [pid(req)])).rows[0];
    if (!p) throw notFound();
    return { post: p };
  });
  const savePost = async (id: string | null, b: z.infer<typeof Post>) => {
    const slug = slugify(b.slug || b.title, 'post');
    const clash = (await db.query('SELECT 1 FROM blog_posts WHERE slug = $1 AND id <> COALESCE($2, \'\')', [slug, id])).rows[0];
    if (clash) throw badRequest('slug_taken', 'Another post uses this URL');
    const publishedAt = b.status === 'published' ? b.published_at ?? new Date() : b.published_at ?? null;
    const vals = [b.title, slug, b.excerpt ?? null, b.content, b.cover_image ?? null, b.author_name ?? null, b.status, publishedAt, b.category_ids, b.seo_title ?? null, b.seo_description ?? null];
    if (id) {
      await db.query(`UPDATE blog_posts SET title = $2, slug = $3, excerpt = $4, content = $5, cover_image = $6, author_name = $7, status = $8, published_at = $9, category_ids = $10,
        seo_title = $11, seo_description = $12, updated_at = now() WHERE id = $1`, [id, ...vals]);
      return id;
    }
    const nid = newId('post');
    await db.query(`INSERT INTO blog_posts (id, title, slug, excerpt, content, cover_image, author_name, status, published_at, category_ids, seo_title, seo_description)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`, [nid, ...vals]);
    return nid;
  };
  app.post('/admin/blog/posts', W, async (req) => ({ id: await savePost(null, parse(Post, req.body)) }));
  app.post('/admin/blog/posts/:id', W, async (req) => ({ id: await savePost(pid(req), parse(Post, req.body)) }));
  app.delete('/admin/blog/posts/:id', W, async (req) => { await db.query('DELETE FROM blog_posts WHERE id = $1', [pid(req)]); return { ok: true }; });
  app.get('/admin/blog/categories', R, async () => ({ categories: (await db.query('SELECT * FROM blog_categories ORDER BY position, name')).rows }));
  app.post('/admin/blog/categories', W, async (req) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(80), description: z.string().max(300).nullable().optional(), position: z.number().int().default(0) }), req.body);
    const id = newId('blogCategory');
    await db.query('INSERT INTO blog_categories (id, name, slug, description, position) VALUES ($1, $2, $3, $4, $5)', [id, b.name, slugify(b.name, 'category'), b.description ?? null, b.position]);
    return { id };
  });
  app.delete('/admin/blog/categories/:id', W, async (req) => { await db.query('DELETE FROM blog_categories WHERE id = $1', [pid(req)]); return { ok: true }; });

  app.get('/store/blog', async (req) => {
    const q = parse(z.object({ category: z.string().max(80).optional(), limit: qInt(12, 1, 50), offset: qInt(0, 0, 1e5) }), req.query);
    const cat = q.category ? (await db.query<{ id: string }>('SELECT id FROM blog_categories WHERE slug = $1', [q.category])).rows[0]?.id : undefined;
    const where = `status = 'published' AND published_at <= now() ${cat ? 'AND $1 = ANY(category_ids)' : ''}`;
    const vals = cat ? [cat] : [];
    return {
      posts: (await db.query(`SELECT id, title, slug, excerpt, cover_image, author_name, published_at, category_ids FROM blog_posts WHERE ${where} ORDER BY published_at DESC LIMIT ${q.limit} OFFSET ${q.offset}`, vals)).rows,
      count: (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM blog_posts WHERE ${where}`, vals)).rows[0].n,
      categories: (await db.query('SELECT id, name, slug FROM blog_categories ORDER BY position, name')).rows,
    };
  });
  app.get('/store/blog/:slug', async (req) => {
    const p = (await db.query(`SELECT * FROM blog_posts WHERE slug = $1 AND status = 'published' AND published_at <= now()`, [(req.params as { slug: string }).slug])).rows[0];
    if (!p) throw notFound('No such post');
    return { post: p };
  });

  // ----- pages -----
  app.get('/admin/pages', R, async () => ({ pages: (await db.query('SELECT * FROM pages ORDER BY footer_group, position, title')).rows }));
  app.post('/admin/pages', W, async (req) => {
    const b = parse(Page, req.body);
    const id = newId('page');
    await db.query(`INSERT INTO pages (id, slug, title, content, is_published, show_in_footer, footer_group, position, seo_description) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, b.slug, b.title, b.content, b.is_published, b.show_in_footer, b.footer_group, b.position, b.seo_description ?? null]).catch((e: Error) => {
      if (/unique/i.test(e.message)) throw badRequest('slug_taken', 'Another page uses this URL');
      throw e;
    });
    return { id };
  });
  app.post('/admin/pages/seed-defaults', W, async () => {
    await db.tx((tx) => ensureDefaultPages(tx));
    return { ok: true };
  });
  app.post('/admin/pages/:id', W, async (req) => {
    const b = parse(Page, req.body);
    await db.query(`UPDATE pages SET slug = $2, title = $3, content = $4, is_published = $5, show_in_footer = $6, footer_group = $7, position = $8, seo_description = $9, updated_at = now() WHERE id = $1`,
      [pid(req), b.slug, b.title, b.content, b.is_published, b.show_in_footer, b.footer_group, b.position, b.seo_description ?? null]).catch((e: Error) => {
      if (/unique/i.test(e.message)) throw badRequest('slug_taken', 'Another page uses this URL');
      throw e;
    });
    return { ok: true };
  });
  app.delete('/admin/pages/:id', W, async (req) => { await db.query('DELETE FROM pages WHERE id = $1', [pid(req)]); return { ok: true }; });
  app.get('/store/pages', async (_req, reply) => {
    reply.header('Cache-Control', 'no-cache');
    return { pages: (await db.query('SELECT slug, title, show_in_footer, footer_group, position FROM pages WHERE is_published ORDER BY position, title')).rows };
  });
  app.get('/store/pages/:slug', async (req, reply) => {
    const p = (await db.query('SELECT slug, title, content, seo_description, updated_at FROM pages WHERE slug = $1 AND is_published', [(req.params as { slug: string }).slug])).rows[0];
    if (!p) throw notFound('No such page');
    reply.header('Cache-Control', 'no-cache');
    return { page: p };
  });

  // ----- reviews -----
  app.get('/store/products/:id/reviews', async (req) => {
    const q = parse(z.object({ limit: qInt(10, 1, 50), offset: qInt(0, 0, 1e5) }), req.query);
    const id = pid(req);
    const reviews = (await db.query(`SELECT id, author_name, rating, title, content, images, is_verified_buyer, reply, created_at FROM product_reviews
      WHERE product_id = $1 AND status = 'approved' ORDER BY created_at DESC LIMIT ${q.limit} OFFSET ${q.offset}`, [id])).rows;
    const totals = (await db.query<{ count: number; average: number | null }>(
      `SELECT count(*)::int AS count, round(avg(rating)::numeric, 1) AS average FROM product_reviews WHERE product_id = $1 AND status = 'approved'`, [id])).rows[0];
    const histogram: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const r of (await db.query<{ rating: number; n: number }>(
      `SELECT rating, count(*)::int AS n FROM product_reviews WHERE product_id = $1 AND status = 'approved' GROUP BY rating`, [id])).rows) histogram[r.rating] = r.n;
    return { reviews, summary: { ...totals, histogram } };
  });
  app.post('/store/products/:id/reviews', { config: { rateLimit: 'review' } }, async (req) => {
    const id = pid(req);
    const b = parse(ReviewIn, req.body);
    const p = (await db.query('SELECT 1 FROM products WHERE id = $1 AND status = \'published\' AND deleted_at IS NULL', [id])).rows[0];
    if (!p) throw notFound('No such product');
    const phone = normalizePhone(b.phone) ?? req.customer?.phone ?? null;
    // A verified buyer: this phone (or account) had this product delivered.
    const verified = phone || req.customer ? !!(await db.query(`SELECT 1 FROM order_items i JOIN orders o ON o.id = i.order_id
      WHERE i.product_id = $1 AND i.delivered_quantity > 0 AND (o.customer_phone = $2 OR o.customer_id = $3) LIMIT 1`, [id, phone, req.customer?.id ?? null])).rows[0] : false;
    const images = b.images.filter((u) => u.startsWith(ctx.config.publicUrl) || (ctx.config.s3?.publicUrl && u.startsWith(ctx.config.s3.publicUrl)));
    await db.query(`INSERT INTO product_reviews (id, product_id, customer_id, is_verified_buyer, author_name, rating, title, content, images) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [newId('review'), id, req.customer?.id ?? null, verified, b.author_name, b.rating, b.title ?? null, b.content, images]);
    return { ok: true, status: 'pending' };
  });
  app.get('/admin/reviews', R, async (req) => {
    const q = parse(z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional(), limit: qInt(50, 1, 200), offset: qInt(0, 0, 1e6) }), req.query);
    return { reviews: (await db.query(`SELECT r.*, p.title AS product_title, p.handle AS product_handle FROM product_reviews r JOIN products p ON p.id = r.product_id
      ${q.status ? 'WHERE r.status = $1' : ''} ORDER BY r.created_at DESC LIMIT ${q.limit} OFFSET ${q.offset}`, q.status ? [q.status] : [])).rows };
  });
  app.post('/admin/reviews/:id', W, async (req) => {
    const b = parse(z.object({ status: z.enum(['pending', 'approved', 'rejected']).optional(), reply: z.string().max(2000).nullable().optional() }), req.body);
    await db.query('UPDATE product_reviews SET status = COALESCE($2, status), reply = CASE WHEN $3::boolean THEN $4 ELSE reply END, updated_at = now() WHERE id = $1',
      [pid(req), b.status ?? null, b.reply !== undefined, b.reply ?? null]);
    return { ok: true };
  });
  app.delete('/admin/reviews/:id', { preHandler: requireStaff('content:delete') }, async (req) => { await db.query('DELETE FROM product_reviews WHERE id = $1', [pid(req)]); return { ok: true }; });
}
