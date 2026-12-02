// Products out and in as a spreadsheet: CSV, one row per variant (a product's own columns on its first row), opens in
// Excel or Google Sheets. Export: everything. Import: a product is matched by its handle (updated) or added; its
// variants by SKU, else by their option values; variants the file doesn't list are left as they are (never removed).
// Categories, collections and brands named that don't exist yet are made. Stock: opening stock for a new variant; for
// one that exists, a number different from what's on hand is recorded as a stock count (the books say so).
// A Shopify export reads too (its column names are understood).
import type { Tx } from '../../db/pool.ts';
import { AppError } from '../../lib/errors.ts';
import { newId, slugify } from '../../lib/ids.ts';
import { countStock } from '../inventory/stock.ts';
import { ProductInput } from './schemas.ts';
import { PRODUCT_SELECT, createProduct, uniqueHandle, updateProduct, type ProductJson } from './service.ts';

type Q = Pick<Tx, 'query'>;

export const COLUMNS = ['Handle', 'Title', 'Status', 'Description', 'Categories', 'Collection', 'Brand', 'Tags', 'Type', 'Model', 'Made to order', 'Featured', 'Photos',
  'Option 1', 'Value 1', 'Option 2', 'Value 2', 'Option 3', 'Value 3', 'SKU', 'Barcode', 'Price', 'Compare at', 'Cost', 'Track stock', 'Allow backorder',
  'Low stock at', 'Weight (g)', 'Variant photo', 'Stock'] as const;
type Col = (typeof COLUMNS)[number];
// Other names a column goes by (Shopify's among them), lower-cased.
const ALIASES: Partial<Record<Col, string[]>> = {
  Description: ['body (html)', 'body', 'description (markdown)'], Brand: ['vendor'], Type: ['product type'], Model: ['model number'],
  Categories: ['category', 'product category'], 'Made to order': ['made-to-order'], Photos: ['image src', 'images', 'image', 'photo'],
  'Option 1': ['option1 name'], 'Value 1': ['option1 value'], 'Option 2': ['option2 name'], 'Value 2': ['option2 value'], 'Option 3': ['option3 name'], 'Value 3': ['option3 value'],
  SKU: ['variant sku'], Barcode: ['variant barcode'], Price: ['variant price'], 'Compare at': ['compare at price', 'variant compare at price', 'compare-at price'],
  Cost: ['cost per item', 'cost price'], 'Track stock': ['variant inventory tracker', 'manage inventory'], 'Allow backorder': ['variant inventory policy', 'backorder'],
  'Low stock at': ['low stock threshold'], 'Weight (g)': ['variant grams', 'weight', 'weight grams'], 'Variant photo': ['variant image'],
  Stock: ['variant inventory qty', 'inventory', 'quantity', 'on hand'],
};

// ---------------------------------------------------------------- CSV

// A cell: quoted when it has to be; one that a spreadsheet would run as a formula (=, +, @) gets a ' first.
const cell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r;]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows: unknown[][]) => `﻿${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;

export function parseCsv(text: string): string[][] {
  const s = text.replace(/^﻿/, '');
  const nl = s.indexOf('\n');
  const head = nl < 0 ? s : s.slice(0, nl);
  const sep = (head.match(/;/g)?.length ?? 0) > (head.match(/,/g)?.length ?? 0) ? ';' : head.includes('\t') && !head.includes(',') ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [], f = '', quoted = false, started = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else quoted = false; } else f += c;
      continue;
    }
    if (c === '"' && !started) { quoted = true; started = true; continue; }
    if (c === sep) { row.push(f); f = ''; started = false; continue; }
    if (c === '\r') continue;
    if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; started = false; continue; }
    f += c; started = true;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

// ---------------------------------------------------------------- export

const yes = (b: boolean) => (b ? 'yes' : 'no');
export async function exportCsv(db: Q) {
  const products = (await db.query<ProductJson & Record<string, any>>(`${PRODUCT_SELECT} WHERE p.deleted_at IS NULL ORDER BY p.title, p.id`)).rows; // eslint-disable-line @typescript-eslint/no-explicit-any
  const rows: unknown[][] = [[...COLUMNS]];
  for (const p of products) {
    const opts = (p.options as { title: string }[]).slice(0, 3);
    for (const [k, v] of (p.variants as Record<string, any>[]).entries()) { // eslint-disable-line @typescript-eslint/no-explicit-any
      const first = k === 0;
      const optCells = [0, 1, 2].flatMap((i) => (opts[i] ? [opts[i].title, v.options?.[opts[i].title] ?? ''] : ['', '']));
      rows.push([
        p.handle, p.title, first ? p.status : '', first ? p.description : '', first ? (p.categories as { name: string }[]).map((c) => c.name).join('; ') : '',
        first ? (p.collection as { title: string } | null)?.title ?? '' : '', first ? (p.brand as { name: string } | null)?.name ?? '' : '', first ? (p.tags as string[]).join(', ') : '',
        first ? p.product_type ?? '' : '', first ? p.model_number ?? '' : '', first ? yes(p.is_made_to_order) : '', first ? yes(p.is_featured) : '',
        first ? (p.images as { url: string }[]).map((i) => i.url).join('; ') : '',
        ...optCells, v.sku ?? '', v.barcode ?? '', v.price, v.compare_at_price ?? '', v.cost_price, yes(v.manage_inventory), yes(v.allow_backorder),
        v.low_stock_threshold, v.weight_grams ?? '', v.image_url ?? '', v.manage_inventory && !p.is_made_to_order ? v.stock_on_hand : '',
      ]);
    }
  }
  return { csv: toCsv(rows), products: products.length, rows: rows.length - 1 };
}

// ---------------------------------------------------------------- import

export type ImportResult = {
  products: { handle: string; title: string; action: 'add' | 'update'; rows: [number, number]; variants_added: number; variants_updated: number;
    stock: { variant: string; from: number | null; to: number }[]; errors: string[] }[];
  made: { categories: string[]; collections: string[]; brands: string[] };
  errors: { row: number | null; message: string }[];
  totals: { add: number; update: number; variants_added: number; variants_updated: number; stock_changes: number };
};

const truthy = (s: string) => /^(y|yes|true|1|on|shopify|continue)$/i.test(s.trim());
const falsy = (s: string) => /^(n|no|false|0|off|deny)$/i.test(s.trim());
const flag = (s: string, dflt: boolean) => (s.trim() === '' ? dflt : truthy(s) ? true : falsy(s) ? false : dflt);
const unquote = (s: string) => s.replace(/^'(?=[=+@])/, '').trim();

export async function importCsv(tx: Tx, text: string, actorId: string | null): Promise<ImportResult> {
  const out: ImportResult = { products: [], made: { categories: [], collections: [], brands: [] }, errors: [], totals: { add: 0, update: 0, variants_added: 0, variants_updated: 0, stock_changes: 0 } };
  const all = parseCsv(text);
  if (all.length < 2) { out.errors.push({ row: null, message: 'The file has no rows under its headings' }); return out; }
  if (all.length > 5001) { out.errors.push({ row: null, message: 'Up to 5,000 rows at a time' }); return out; }
  const head = all[0].map((h) => h.trim().toLowerCase());
  const at = Object.fromEntries(COLUMNS.map((c) => [c, head.findIndex((h) => h === c.toLowerCase() || (ALIASES[c] ?? []).includes(h))])) as Record<Col, number>;
  if (at.Handle < 0 && at.Title < 0) { out.errors.push({ row: null, message: 'A Handle or a Title column is needed (the first row is the headings)' }); return out; }
  const rows = all.slice(1).map((r, k) => ({ line: k + 2, get: (c: Col) => (at[c] >= 0 ? unquote(r[at[c]] ?? '') : '') }));

  // Rows by product (their handle, or their title made into one).
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const key = slugify(r.get('Handle') || r.get('Title'));
    if (!key) { out.errors.push({ row: r.line, message: 'No handle or title' }); continue; }
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }

  // Categories, collections and brands by name (made when missing).
  const taxIds = new Map<string, string>();
  // Made while importing the product at hand: forgotten if that product is rolled back (they go with it).
  let fresh: { k: string; table: 'categories' | 'collections' | 'brands'; name: string }[] = [];
  const tax = async (table: 'categories' | 'collections' | 'brands', name: string) => {
    const k = `${table}:${name.toLowerCase()}`;
    if (taxIds.has(k)) return taxIds.get(k)!;
    const col = table === 'collections' ? 'title' : 'name';
    let id = (await tx.query<{ id: string }>(`SELECT id FROM ${table} WHERE lower(${col}) = lower($1) ORDER BY created_at LIMIT 1`, [name])).rows[0]?.id;
    if (!id) {
      id = newId(table === 'categories' ? 'category' : table === 'collections' ? 'collection' : 'brand');
      await tx.query(`INSERT INTO ${table} (id, ${col}, handle) VALUES ($1, $2, $3)`, [id, name, await uniqueHandle(tx, table, name)]);
      out.made[table].push(name);
      fresh.push({ k, table, name });
    }
    taxIds.set(k, id);
    return id;
  };

  for (const [handle, grp] of groups) {
    const first = (c: Col) => grp.map((r) => r.get(c)).find((x) => x !== '') ?? '';
    const lines: [number, number] = [grp[0].line, grp.at(-1)!.line];
    const sum: ImportResult['products'][number] = { handle, title: first('Title'), action: 'add', rows: lines, variants_added: 0, variants_updated: 0, stock: [], errors: [] };
    out.products.push(sum);
    const fail = (m: string, row: number | null = lines[0]) => { sum.errors.push(m); out.errors.push({ row, message: `${sum.title || handle}: ${m}` }); };
    fresh = [];
    await tx.exec('SAVEPOINT import_product');
    try {
      const ex = (await tx.query<ProductJson & Record<string, any>>(`${PRODUCT_SELECT} WHERE p.handle = $1 AND p.deleted_at IS NULL`, [handle])).rows[0]; // eslint-disable-line @typescript-eslint/no-explicit-any
      if (ex) { sum.action = 'update'; sum.title = sum.title || ex.title; }
      if (!ex && !first('Title')) { fail('a new product needs a Title'); throw new Skip(); }
      const exOpts = (ex?.options ?? []) as { title: string; values: string[] }[];
      const csvNames = [1, 2, 3].map((i) => first(`Option ${i}` as Col)).filter(Boolean);
      if (ex && csvNames.length && exOpts.length && csvNames.join('|').toLowerCase() !== exOpts.map((o) => o.title).join('|').toLowerCase()) {
        fail(`its options (${csvNames.join(', ')}) aren't the product's own (${exOpts.map((o) => o.title).join(', ')})`); throw new Skip();
      }
      const names = csvNames.length ? csvNames : exOpts.map((o) => o.title);
      type V = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
      const exVars: V[] = (ex?.variants ?? []) as V[];
      const variants: V[] = exVars.map((v) => ({ ...v }));
      const values = new Map(names.map((n) => [n, [...(exOpts.find((o) => o.title === n)?.values ?? [])]]));
      const stockTo = new Map<V, number>();
      const made = first('Made to order') !== '' ? truthy(first('Made to order')) : !!ex?.is_made_to_order;
      const vrows = grp.filter((r) => r.get('Price') || r.get('SKU') || [1, 2, 3].some((i) => r.get(`Value ${i}` as Col)) || r.get('Stock') || r.get('Barcode'));
      if (!names.length && vrows.length > 1 && !ex) { fail(`${vrows.length} rows but no option columns: a product with variants needs Option 1 / Value 1`); throw new Skip(); }
      for (const r of vrows) {
        const opts: Record<string, string> = {};
        names.forEach((n, i) => { const val = r.get(`Value ${i + 1}` as Col); if (val) opts[n] = val; });
        const sku = r.get('SKU');
        let v = (sku && variants.find((x) => x.sku && x.sku.toLowerCase() === sku.toLowerCase()))
          || (names.length && names.every((n) => opts[n]) ? variants.find((x) => names.every((n) => x.options?.[n] === opts[n])) : undefined)
          || (!names.length && variants.length === 1 ? variants[0] : undefined);
        if (!v) {
          if (names.length && !names.every((n) => opts[n])) { fail(`give ${names.filter((n) => !opts[n]).join(' and ')} (or the SKU of one it has)`, r.line); continue; }
          if (!r.get('Price')) { fail(`a new variant needs a Price`, r.line); continue; }
          v = { title: names.length ? names.map((n) => opts[n]).join(' / ') : 'Default', options: names.length ? opts : {}, price: 0, cost_price: 0, manage_inventory: !made,
            allow_backorder: false, low_stock_threshold: 3, sku: null, barcode: null, compare_at_price: null, weight_grams: null, image_url: null, _new: true };
          variants.push(v);
          sum.variants_added++;
        } else if (!v._new && !v._seen) { sum.variants_updated++; }
        v._seen = true;
        for (const n of names) if (opts[n] && !values.get(n)!.includes(opts[n])) values.get(n)!.push(opts[n]);
        const num = (c: Col) => { const t = r.get(c).replace(/[,৳\s]|tk|bdt/gi, ''); if (t === '') return undefined; const x = Number(t); if (!Number.isFinite(x)) { fail(`${c} "${r.get(c)}" isn't a number`, r.line); return undefined; } return x; };
        const set = <K extends string>(k: K, val: unknown) => { if (val !== undefined && val !== '') v![k] = val; };
        set('price', num('Price')); set('compare_at_price', num('Compare at')); set('cost_price', num('Cost'));
        set('sku', sku); set('barcode', r.get('Barcode')); set('image_url', r.get('Variant photo'));
        const low = num('Low stock at'); if (low !== undefined) v.low_stock_threshold = Math.round(low);
        const w = num('Weight (g)'); if (w !== undefined) v.weight_grams = Math.round(w);
        if (r.get('Track stock')) v.manage_inventory = flag(r.get('Track stock'), v.manage_inventory);
        if (r.get('Allow backorder')) v.allow_backorder = flag(r.get('Allow backorder'), v.allow_backorder);
        const st = num('Stock');
        if (st !== undefined) {
          if (st < 0 || !Number.isInteger(st)) fail(`Stock must be a whole number`, r.line);
          else stockTo.set(v, st);
        }
      }
      if (sum.errors.length) throw new Skip();
      const photos = [...new Set(grp.flatMap((r) => r.get('Photos').split(/[;\s|]+/).map((u) => u.trim()).filter((u) => /^https?:\/\/|^\//.test(u))))];
      const cats = first('Categories') ? first('Categories').split(/[;|]/).map((x) => x.trim()).filter(Boolean) : null;
      const status = first('Status').toLowerCase();
      const body = {
        title: first('Title') || ex?.title, ...(ex ? {} : { handle }),
        ...(status ? { status: status === 'active' || status === 'live' ? 'published' : status } : ex ? {} : { status: 'published' }),
        ...(first('Description') || !ex ? { description: first('Description') } : {}),
        ...(cats ? { category_ids: await Promise.all(cats.map((c) => tax('categories', c))) } : {}),
        ...(first('Collection') ? { collection_id: await tax('collections', first('Collection')) } : {}),
        ...(first('Brand') ? { brand_id: await tax('brands', first('Brand')) } : {}),
        ...(first('Tags') ? { tags: [...new Set(first('Tags').split(',').map((t) => t.trim()).filter(Boolean))] } : {}),
        ...(first('Type') ? { product_type: first('Type') } : {}), ...(first('Model') ? { model_number: first('Model') } : {}),
        ...(first('Made to order') ? { is_made_to_order: made } : {}), ...(first('Featured') ? { is_featured: truthy(first('Featured')) } : {}),
        ...(photos.length ? { images: photos.map((url) => ({ url })) } : {}),
        options: names.map((n) => ({ title: n, values: values.get(n)! })),
        variants: variants.map((v) => ({
          ...(v._new ? {} : { id: v.id }), title: v.title, options: v.options ?? {}, price: Number(v.price), compare_at_price: v.compare_at_price === null ? null : Number(v.compare_at_price),
          cost_price: Number(v.cost_price), sku: v.sku || null, barcode: v.barcode || null, manage_inventory: made ? false : !!v.manage_inventory, allow_backorder: !!v.allow_backorder,
          low_stock_threshold: Number(v.low_stock_threshold), weight_grams: v.weight_grams === null || v.weight_grams === undefined ? null : Number(v.weight_grams), image_url: v.image_url || null,
          ...(v._new ? { initial_stock: !made && v.manage_inventory ? stockTo.get(v) ?? 0 : 0 } : {}),
        })),
      };
      const parsed = ex ? ProductInput.partial().safeParse(body) : ProductInput.safeParse(body);
      if (!parsed.success) {
        for (const i of parsed.error.issues.slice(0, 3)) fail(`${i.path.join(' ') || 'row'}: ${i.message}`);
        throw new Skip();
      }
      const id = ex ? ex.id : await createProduct(tx, parsed.data as ProductInput, actorId);
      if (ex) await updateProduct(tx, id, parsed.data, actorId);
      // Stock given for variants that were there: counted to it.
      for (const [v, to] of stockTo) {
        if (v._new) { if (to) sum.stock.push({ variant: v.title, from: null, to }); continue; }
        if (made || !v.manage_inventory || v.stock_on_hand === to) continue;
        await countStock(tx, v.id, to, { unit_cost: Number(v.cost_price), note: 'Set by a product import', actor_id: actorId });
        sum.stock.push({ variant: v.title, from: v.stock_on_hand, to });
      }
      await tx.exec('RELEASE SAVEPOINT import_product');
      out.totals[sum.action]++;
      out.totals.variants_added += sum.variants_added; out.totals.variants_updated += sum.variants_updated; out.totals.stock_changes += sum.stock.length;
    } catch (e) {
      await tx.exec('ROLLBACK TO SAVEPOINT import_product');
      for (const f of fresh) { taxIds.delete(f.k); out.made[f.table] = out.made[f.table].filter((x) => x !== f.name); }
      if (e instanceof Skip) continue;
      if (e instanceof AppError) { fail(e.message); continue; }
      throw e;
    }
  }
  return out;
}

class Skip extends Error {}
