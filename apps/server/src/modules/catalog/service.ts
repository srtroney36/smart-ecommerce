// Products, variants, options, images and taxonomy. Admin edits a product as one document (the editor sends the
// whole product); the storefront and the AI read the same JSON shape (productJson).
import type { Tx } from '../../db/pool.ts';
import { badRequest, notFound } from '../../lib/errors.ts';
import { newId, slugify } from '../../lib/ids.ts';
import { moveStock, receiveBatch } from '../inventory/stock.ts';
import { settleCodes } from './codes.ts';
import type { ProductInput } from './schemas.ts';

type Q = Pick<Tx, 'query'>;

export async function uniqueHandle(tx: Q, table: 'products' | 'categories' | 'collections' | 'brands', base: string, exceptId?: string) {
  const root = slugify(base);
  for (let i = 0; i < 50; i++) {
    const h = i === 0 ? root : `${root}-${i + 1}`;
    const r = await tx.query(`SELECT 1 FROM ${table} WHERE handle = $1 AND ($2::text IS NULL OR id <> $2)`, [h, exceptId ?? null]);
    if (!r.rows[0]) return h;
  }
  return `${root}-${Date.now().toString(36)}`;
}

// The product as everyone reads it. `available` is what can still be sold (null: unlimited — not tracked,
// backorders allowed, or made to order).
export const PRODUCT_SELECT = `
  SELECT p.id, p.title, p.handle, p.subtitle, p.description, p.status, p.thumbnail, p.product_type, p.tags, p.model_number,
    p.is_made_to_order, p.is_featured, p.seo_title, p.seo_description, p.ai_notes, p.metadata, p.created_at, p.updated_at,
    p.brand_id, p.collection_id,
    (SELECT json_build_object('id', b.id, 'name', b.name, 'handle', b.handle, 'logo_url', b.logo_url) FROM brands b WHERE b.id = p.brand_id) AS brand,
    (SELECT json_build_object('id', c.id, 'title', c.title, 'handle', c.handle) FROM collections c WHERE c.id = p.collection_id) AS collection,
    COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'handle', c.handle) ORDER BY c.position)
      FROM product_categories pc JOIN categories c ON c.id = pc.category_id WHERE pc.product_id = p.id), '[]') AS categories,
    COALESCE((SELECT json_agg(json_build_object('id', i.id, 'url', i.url, 'alt', i.alt) ORDER BY i.position)
      FROM product_images i WHERE i.product_id = p.id), '[]') AS images,
    COALESCE((SELECT json_agg(json_build_object('id', o.id, 'title', o.title, 'values', o.values) ORDER BY o.position)
      FROM product_options o WHERE o.product_id = p.id), '[]') AS options,
    COALESCE((SELECT json_agg(json_build_object('id', v.id, 'title', v.title, 'sku', v.sku, 'barcode', v.barcode, 'options', v.options,
        'price', v.price, 'compare_at_price', v.compare_at_price, 'manage_inventory', v.manage_inventory, 'allow_backorder', v.allow_backorder,
        'stock_on_hand', v.stock_on_hand, 'stock_reserved', v.stock_reserved, 'low_stock_threshold', v.low_stock_threshold,
        'weight_grams', v.weight_grams, 'image_url', v.image_url, 'cost_price', v.cost_price,
        'available', CASE WHEN NOT v.manage_inventory OR v.allow_backorder OR p.is_made_to_order THEN NULL
                          ELSE GREATEST(0, v.stock_on_hand - v.stock_reserved) END) ORDER BY v.position, v.created_at)
      FROM variants v WHERE v.product_id = p.id AND v.deleted_at IS NULL), '[]') AS variants,
    (SELECT json_build_object('average', round(avg(r.rating)::numeric, 1), 'count', count(*))
      FROM product_reviews r WHERE r.product_id = p.id AND r.status = 'approved') AS rating
  FROM products p`;

export type ProductJson = Record<string, unknown> & {
  id: string; title: string; handle: string; status: string; is_made_to_order: boolean;
  variants: { id: string; title: string; price: number; compare_at_price: number | null; available: number | null; cost_price: number; options: Record<string, string>; sku: string | null; image_url: string | null }[];
  images: { url: string }[]; thumbnail: string | null;
};

// The storefront must never see cost prices or the AI's internal notes.
export function publicProduct(p: ProductJson) {
  const { ai_notes: _ai, metadata: _m, ...rest } = p as ProductJson & { ai_notes: unknown; metadata: unknown };
  return {
    ...rest,
    variants: p.variants.map(({ cost_price: _c, ...v }) => ({ ...v, in_stock: v.available === null || v.available > 0 })),
  };
}

export async function getProduct(db: Q, id: string): Promise<ProductJson | null> {
  const r = await db.query<ProductJson>(`${PRODUCT_SELECT} WHERE p.id = $1 AND p.deleted_at IS NULL`, [id]);
  return r.rows[0] ?? null;
}

export async function getProductByHandle(db: Q, handle: string, publishedOnly = true): Promise<ProductJson | null> {
  const r = await db.query<ProductJson>(`${PRODUCT_SELECT} WHERE p.handle = $1 AND p.deleted_at IS NULL ${publishedOnly ? "AND p.status = 'published'" : ''}`, [handle]);
  return r.rows[0] ?? null;
}

async function setImages(tx: Tx, productId: string, images: ProductInput['images']) {
  await tx.query('DELETE FROM product_images WHERE product_id = $1', [productId]);
  for (const [i, img] of images.entries()) {
    await tx.query('INSERT INTO product_images (id, product_id, url, alt, position) VALUES ($1, $2, $3, $4, $5)', [newId('image'), productId, img.url, img.alt ?? null, i]);
  }
}

async function setOptions(tx: Tx, productId: string, options: ProductInput['options']) {
  await tx.query('DELETE FROM product_options WHERE product_id = $1', [productId]);
  for (const [i, o] of options.entries()) {
    await tx.query('INSERT INTO product_options (id, product_id, title, values, position) VALUES ($1, $2, $3, $4, $5)', [newId('option'), productId, o.title, o.values, i]);
  }
}

async function setCategories(tx: Tx, productId: string, ids: string[]) {
  await tx.query('DELETE FROM product_categories WHERE product_id = $1', [productId]);
  for (const cid of new Set(ids)) {
    const ok = await tx.query('SELECT 1 FROM categories WHERE id = $1', [cid]);
    if (!ok.rows[0]) throw badRequest('unknown_category', `Unknown category ${cid}`);
    await tx.query('INSERT INTO product_categories (product_id, category_id) VALUES ($1, $2)', [productId, cid]);
  }
}

// Every variant must pick one listed value for each option.
function checkVariantOptions(options: ProductInput['options'], variants: ProductInput['variants']) {
  if (!options.length) return;
  const seen = new Set<string>();
  for (const v of variants) {
    for (const o of options) {
      const val = v.options[o.title];
      if (!val || !o.values.includes(val)) throw badRequest('invalid_variant_options', `Variant "${v.title}" needs a ${o.title} from: ${o.values.join(', ')}`);
    }
    const key = options.map((o) => v.options[o.title]).join('\u0000');
    if (seen.has(key)) throw badRequest('duplicate_variant', `Two variants have the same options (${v.title})`);
    seen.add(key);
  }
}

async function writeVariants(tx: Tx, productId: string, title: string, options: { title: string }[], input: ProductInput['variants'], actorId: string | null, isCreate: boolean) {
  const existing = new Set((await tx.query<{ id: string }>('SELECT id FROM variants WHERE product_id = $1 AND deleted_at IS NULL', [productId])).rows.map((r) => r.id));
  // SKUs (made where blank) and barcodes checked first; those kept are cleared, so two variants can swap codes.
  const variants = await settleCodes(tx, productId, title, options, input);
  await tx.query('UPDATE variants SET sku = NULL, barcode = NULL WHERE product_id = $1 AND id = ANY($2)', [productId, variants.map((v) => v.id).filter(Boolean)]);
  const kept = new Set<string>();
  for (const [i, v] of variants.entries()) {
    const fields = [v.title, v.sku || null, v.barcode || null, JSON.stringify(v.options), v.price, v.compare_at_price ?? null, v.cost_price,
      v.manage_inventory, v.allow_backorder, v.low_stock_threshold, v.weight_grams ?? null, v.image_url || null, i];
    if (v.id && existing.has(v.id)) {
      await tx.query(`UPDATE variants SET title = $2, sku = $3, barcode = $4, options = $5, price = $6, compare_at_price = $7, cost_price = $8,
        manage_inventory = $9, allow_backorder = $10, low_stock_threshold = $11, weight_grams = $12, image_url = $13, position = $14, updated_at = now()
        WHERE id = $1`, [v.id, ...fields]);
      kept.add(v.id);
    } else {
      const id = newId('variant');
      await tx.query(`INSERT INTO variants (id, product_id, title, sku, barcode, options, price, compare_at_price, cost_price,
        manage_inventory, allow_backorder, low_stock_threshold, weight_grams, image_url, position)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`, [id, productId, ...fields]);
      kept.add(id);
      // Opening stock: a cost layer at the variant's cost price, so the first sales are costed.
      if (v.initial_stock && v.manage_inventory) {
        await receiveBatch(tx, { variant_id: id, quantity: v.initial_stock, unit_cost: v.cost_price, source: 'opening', note: isCreate ? 'Opening stock' : 'Opening stock (new variant)', actor_id: actorId });
      }
    }
  }
  for (const id of existing) {
    if (!kept.has(id)) {
      // Stock still reserved for open orders: keep the variant so those orders can ship.
      const held = await tx.query<{ n: number }>('SELECT COALESCE(sum(quantity), 0)::int AS n FROM stock_reservations WHERE variant_id = $1', [id]);
      if (held.rows[0].n > 0) throw badRequest('variant_reserved', 'A variant you removed is reserved for open orders; cancel or ship those first');
      // Units still on its shelf are written off with it, so the stock books say where they went.
      const v = (await tx.query<{ stock_on_hand: number; manage_inventory: boolean; title: string }>('SELECT stock_on_hand, manage_inventory, title FROM variants WHERE id = $1', [id])).rows[0];
      if (v.manage_inventory && v.stock_on_hand !== 0) {
        await moveStock(tx, { variant_id: id, delta: -v.stock_on_hand, reason: 'adjustment', ref_type: 'variant_removed', ref_id: id, note: `Variant ${v.title} removed from the product`, actor_id: actorId });
      }
      await tx.query('UPDATE variants SET deleted_at = now() WHERE id = $1', [id]);
    }
  }
}

export async function createProduct(tx: Tx, input: ProductInput, actorId: string | null) {
  checkVariantOptions(input.options, input.variants);
  const id = newId('product');
  const handle = input.handle ? await uniqueHandle(tx, 'products', input.handle) : await uniqueHandle(tx, 'products', input.title);
  const thumbnail = input.thumbnail || input.images[0]?.url || null;
  await tx.query(`INSERT INTO products (id, title, handle, subtitle, description, status, thumbnail, brand_id, collection_id, product_type, tags,
      model_number, is_made_to_order, is_featured, seo_title, seo_description, ai_notes)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
  [id, input.title, handle, input.subtitle ?? null, input.description, input.status, thumbnail, input.brand_id || null, input.collection_id || null,
    input.product_type ?? null, input.tags, input.model_number ?? null, input.is_made_to_order, input.is_featured, input.seo_title ?? null,
    input.seo_description ?? null, JSON.stringify(input.ai_notes)]);
  await setImages(tx, id, input.images);
  await setOptions(tx, id, input.options);
  await setCategories(tx, id, input.category_ids);
  await writeVariants(tx, id, input.title, input.options, input.variants, actorId, true);
  return id;
}

const SIMPLE_COLUMNS = ['title', 'subtitle', 'description', 'status', 'thumbnail', 'brand_id', 'collection_id', 'product_type', 'tags',
  'model_number', 'is_made_to_order', 'is_featured', 'seo_title', 'seo_description'] as const;

export async function updateProduct(tx: Tx, id: string, patch: Partial<ProductInput>, actorId: string | null) {
  const cur = (await tx.query<{ id: string; title: string }>('SELECT id, title FROM products WHERE id = $1 AND deleted_at IS NULL FOR UPDATE', [id])).rows[0];
  if (!cur) throw notFound('No such product');
  const sets: string[] = [];
  const vals: unknown[] = [id];
  for (const col of SIMPLE_COLUMNS) {
    if (patch[col] !== undefined) { vals.push(patch[col] === '' ? null : patch[col]); sets.push(`${col} = $${vals.length}`); }
  }
  if (patch.handle) { vals.push(await uniqueHandle(tx, 'products', patch.handle, id)); sets.push(`handle = $${vals.length}`); }
  if (patch.ai_notes) { vals.push(JSON.stringify(patch.ai_notes)); sets.push(`ai_notes = $${vals.length}`); }
  if (sets.length) await tx.query(`UPDATE products SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, vals);
  if (patch.images) {
    await setImages(tx, id, patch.images);
    if (patch.thumbnail === undefined) await tx.query('UPDATE products SET thumbnail = $2 WHERE id = $1', [id, patch.images[0]?.url ?? null]);
  }
  if (patch.options) await setOptions(tx, id, patch.options);
  if (patch.category_ids) await setCategories(tx, id, patch.category_ids);
  if (patch.variants) {
    const options = patch.options ?? (await tx.query<{ title: string; values: string[] }>('SELECT title, values FROM product_options WHERE product_id = $1 ORDER BY position', [id])).rows;
    checkVariantOptions(options, patch.variants);
    await writeVariants(tx, id, patch.title ?? cur.title, options, patch.variants, actorId, false);
  }
}

export type ProductListQuery = {
  q?: string; status?: string; category?: string; collection?: string; brand?: string; ids?: string[];
  in_stock?: boolean; featured?: boolean; min_price?: number; max_price?: number; stock?: 'low' | 'out';
  sort?: 'newest' | 'price_asc' | 'price_desc' | 'title' | 'featured'; limit: number; offset: number;
};

// One list for admin and storefront; the storefront passes status = 'published' and maps through publicProduct.
export async function listProducts(db: Q, f: ProductListQuery) {
  const where = ['p.deleted_at IS NULL'];
  const vals: unknown[] = [];
  const add = (sql: string, v: unknown) => { vals.push(v); where.push(sql.replaceAll('$?', `$${vals.length}`)); };
  if (f.status) add('p.status = $?', f.status);
  if (f.q) add(`(p.title ILIKE $? OR p.model_number ILIKE $? OR EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.deleted_at IS NULL AND v.sku ILIKE $?))`, `%${f.q.replace(/[%_]/g, '')}%`);
  if (f.category) add(`EXISTS (SELECT 1 FROM product_categories pc JOIN categories c ON c.id = pc.category_id WHERE pc.product_id = p.id AND (c.handle = $? OR c.id = $? OR c.parent_id IN (SELECT id FROM categories WHERE handle = $? OR id = $?)))`, f.category);
  if (f.collection) add('p.collection_id IN (SELECT id FROM collections WHERE handle = $? OR id = $?)', f.collection);
  if (f.brand) add('p.brand_id IN (SELECT id FROM brands WHERE handle = $? OR id = $?)', f.brand);
  if (f.ids?.length) add('p.id = ANY($?)', f.ids);
  if (f.featured) where.push('p.is_featured');
  // Stock: low (a tracked variant at or under its alert level), out (nothing of it can be sold).
  if (f.stock === 'low') where.push(`NOT p.is_made_to_order AND EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.deleted_at IS NULL
    AND v.manage_inventory AND NOT v.allow_backorder AND v.stock_on_hand - v.stock_reserved <= v.low_stock_threshold)`);
  if (f.stock === 'out') where.push(`NOT p.is_made_to_order AND NOT EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.deleted_at IS NULL
    AND (NOT v.manage_inventory OR v.allow_backorder OR v.stock_on_hand - v.stock_reserved > 0))`);
  if (f.in_stock) where.push(`(p.is_made_to_order OR EXISTS (SELECT 1 FROM variants v WHERE v.product_id = p.id AND v.deleted_at IS NULL
    AND (NOT v.manage_inventory OR v.allow_backorder OR v.stock_on_hand - v.stock_reserved > 0)))`);
  const minPrice = '(SELECT min(v.price) FROM variants v WHERE v.product_id = p.id AND v.deleted_at IS NULL)';
  if (f.min_price !== undefined) add(`${minPrice} >= $?`, f.min_price);
  if (f.max_price !== undefined) add(`${minPrice} <= $?`, f.max_price);
  const order = {
    newest: 'p.created_at DESC', title: 'p.title ASC', featured: 'p.is_featured DESC, p.created_at DESC',
    price_asc: `${minPrice} ASC NULLS LAST`, price_desc: `${minPrice} DESC NULLS LAST`,
  }[f.sort ?? 'newest'];
  const w = `WHERE ${where.join(' AND ')}`;
  const count = (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM products p ${w}`, vals)).rows[0].n;
  vals.push(f.limit, f.offset);
  const rows = (await db.query<ProductJson>(`${PRODUCT_SELECT} ${w} ORDER BY ${order}, p.id LIMIT $${vals.length - 1} OFFSET $${vals.length}`, vals)).rows;
  return { products: rows, count, limit: f.limit, offset: f.offset };
}

export async function deleteProduct(tx: Tx, id: string) {
  const held = await tx.query<{ n: number }>(`SELECT COALESCE(sum(r.quantity), 0)::int AS n FROM stock_reservations r JOIN variants v ON v.id = r.variant_id WHERE v.product_id = $1`, [id]);
  if (held.rows[0].n > 0) throw badRequest('product_reserved', 'This product is reserved for open orders; ship or cancel them first');
  // Soft delete: past orders keep pointing at it.
  const r = await tx.query(`UPDATE products SET deleted_at = now(), status = 'archived', handle = handle || '-deleted-' || substr(id, length(id) - 5) WHERE id = $1 AND deleted_at IS NULL`, [id]);
  if (!r.rowCount) throw notFound('No such product');
  await tx.query('UPDATE variants SET deleted_at = now() WHERE product_id = $1 AND deleted_at IS NULL', [id]);
}
