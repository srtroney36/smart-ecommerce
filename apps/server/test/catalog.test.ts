// Products: SKUs made and kept unique, barcodes checked and made, variants added and removed with the stock books
// kept right, the products page's counts and filters.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { barcodeProblem, checkDigit, optionCode, skuFor, skuPrefix } from '../src/modules/catalog/codes.ts';
import { body, testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(async () => { await t.close(); });

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const create = (b: Row) => t.admin('POST', '/admin/products', { status: 'published', ...b });
const variable = (title: string, extra: Row = {}) => create({
  title, options: [{ title: 'Colour', values: ['Red', 'Charcoal'] }, { title: 'Size', values: ['M', 'XL'] }],
  variants: ['Red', 'Charcoal'].flatMap((c) => ['M', 'XL'].map((sz) => ({ title: `${c} / ${sz}`, options: { Colour: c, Size: sz }, price: 900, cost_price: 300, initial_stock: 4 }))),
  ...extra,
});

describe('products: codes and stock', () => {
  it('codes: prefixes, option codes, GTIN check digits', () => {
    assert.equal(skuPrefix('Terracotta Bud Vase'), 'TBV');
    assert.equal(skuPrefix('Brass Lamp'), 'BRALAM');
    assert.equal(skuPrefix('Lamp'), 'LAMP');
    assert.equal(optionCode('Charcoal'), 'CHA');
    assert.equal(optionCode('xl'), 'XL');
    assert.equal(skuFor('TBV', ['Red', 'M']), 'TBV-RED-M');
    assert.equal(checkDigit('400638133393'), 1); // 4006381333931, a real EAN-13
    assert.equal(barcodeProblem('4006381333931'), null);
    assert.match(barcodeProblem('4006381333932')!, /should be 1/);
    assert.equal(barcodeProblem('CUSTOM-123'), null); // a free code (Code 128)
    assert.ok(barcodeProblem('has space'));
  });

  it('SKUs are made where blank, unique across products; a taken SKU or barcode is refused, saying who has it', async () => {
    const a = body<Row>(await variable('Woven Market Tote')).product;
    assert.deepEqual(a.variants.map((v: Row) => v.sku), ['WMT-RED-M', 'WMT-RED-XL', 'WMT-CHA-M', 'WMT-CHA-XL']);
    // Same name again: its SKUs don't clash.
    const b = body<Row>(await variable('Woven Market Tote')).product;
    assert.equal(b.variants[0].sku, 'WMT-RED-M-2');
    // A SKU another product has (any case), and two of its own the same: refused.
    const taken = await create({ title: 'Other', variants: [{ title: 'Default', sku: 'wmt-red-m', price: 1 }] });
    assert.equal(taken.statusCode, 400);
    assert.equal(taken.json().error, 'sku_taken');
    assert.match(taken.json().message, /Woven Market Tote · Red \/ M/);
    const twice = await create({ title: 'Twice', options: [{ title: 'Size', values: ['S', 'M'] }],
      variants: [{ title: 'S', options: { Size: 'S' }, sku: 'TW-1', price: 1 }, { title: 'M', options: { Size: 'M' }, sku: 'tw-1', price: 1 }] });
    assert.equal(twice.json().error, 'duplicate_sku');
    // Barcodes: the check digit, and one per variant.
    assert.equal((await create({ title: 'Bad code', variants: [{ title: 'Default', barcode: '4006381333932', price: 1 }] })).json().error, 'invalid_barcode');
    body(await create({ title: 'Good code', variants: [{ title: 'Default', barcode: '4006381333931', price: 1 }] }));
    assert.equal((await create({ title: 'Same code', variants: [{ title: 'Default', barcode: '4006381333931', price: 1 }] })).json().error, 'barcode_taken');
    // Two variants of one product can swap their SKUs in one save.
    const swap = a.variants.map((v: Row, i: number) => ({ ...v, sku: a.variants[i === 0 ? 1 : i === 1 ? 0 : i].sku }));
    const swapped = body<Row>(await t.admin('POST', `/admin/products/${a.id}`, { variants: swap })).product;
    assert.deepEqual(swapped.variants.slice(0, 2).map((v: Row) => v.sku), ['WMT-RED-XL', 'WMT-RED-M']);
    // As you type: who already has a code.
    const check = body<Row>(await t.admin('POST', '/admin/products/codes/check', { product_id: b.id, skus: ['WMT-RED-XL', 'FREE-1'], barcodes: ['4006381333931'] }));
    assert.deepEqual(Object.keys(check.sku), ['WMT-RED-XL']);
    assert.match(check.barcode['4006381333931'], /Good code/);
  });

  it('barcodes made here are valid EAN-13s in the in-store range, never reused', async () => {
    const r = body<{ barcodes: string[] }>(await t.admin('POST', '/admin/products/barcodes', { count: 3 }));
    assert.equal(new Set(r.barcodes).size, 3);
    for (const b of r.barcodes) { assert.match(b, /^20\d{11}$/); assert.equal(barcodeProblem(b), null); }
    body(await create({ title: 'Coded', variants: [{ title: 'Default', barcode: r.barcodes[0], price: 1 }] }));
    const next = body<{ barcodes: string[] }>(await t.admin('POST', '/admin/products/barcodes', { count: 2 })).barcodes;
    assert.ok(!next.some((b) => r.barcodes.includes(b)));
  });

  it('variants added later get opening stock; one removed with stock left is written off (the books say so)', async () => {
    const p = body<Row>(await variable('Stock Basket')).product;
    const gone = p.variants[3];
    const kept = p.variants.slice(0, 3);
    const extra = { title: 'Charcoal / XXL', options: { Colour: 'Charcoal', Size: 'XXL' }, price: 950, cost_price: 320, initial_stock: 6 };
    const next = body<Row>(await t.admin('POST', `/admin/products/${p.id}`, {
      options: [{ title: 'Colour', values: ['Red', 'Charcoal'] }, { title: 'Size', values: ['M', 'XL', 'XXL'] }], variants: [...kept, extra] })).product;
    assert.equal(next.variants.length, 4);
    const added = next.variants.find((v: Row) => v.title === 'Charcoal / XXL');
    assert.deepEqual([added.stock_on_hand, added.sku], [6, 'STOBAS-CHA-XXL']);
    const v = (await t.ctx.db.query<Row>('SELECT stock_on_hand, deleted_at FROM variants WHERE id = $1', [gone.id])).rows[0];
    assert.equal(v.stock_on_hand, 0);
    assert.ok(v.deleted_at);
    const m = (await t.ctx.db.query<Row>(`SELECT delta, note FROM stock_movements WHERE variant_id = $1 AND ref_type = 'variant_removed'`, [gone.id])).rows[0];
    assert.deepEqual([m.delta, m.note], [-4, 'Variant Charcoal / XL removed from the product']);
    // On hand is still exactly its movements.
    const drift = (await t.ctx.db.query<Row>(`SELECT count(*)::int AS n FROM variants v WHERE v.stock_on_hand <> COALESCE((SELECT sum(delta) FROM stock_movements m WHERE m.variant_id = v.id), 0)`)).rows[0].n;
    assert.equal(drift, 0);
  });

  it('the products page: counts by status and stock, and the stock filters', async () => {
    body(await create({ title: 'Empty Shelf', variants: [{ title: 'Default', price: 100, initial_stock: 0 }] }));
    body(await create({ title: 'Nearly Gone', variants: [{ title: 'Default', price: 100, initial_stock: 2, low_stock_threshold: 3 }] }));
    body(await create({ title: 'A Draft', status: 'draft', variants: [{ title: 'Default', price: 100 }] }));
    const s = body<Row>(await t.admin('GET', '/admin/products/summary'));
    assert.ok(s.status.all >= 3 && s.status.draft >= 1);
    assert.ok(s.stock.out >= 1 && s.stock.low >= 2);
    const out = body<Row>(await t.admin('GET', '/admin/products?stock=out&limit=100')).products.map((p: Row) => p.title);
    assert.ok(out.includes('Empty Shelf') && !out.includes('Nearly Gone'));
    const low = body<Row>(await t.admin('GET', '/admin/products?stock=low&limit=100')).products.map((p: Row) => p.title);
    assert.ok(low.includes('Nearly Gone') && low.includes('Empty Shelf'));
  });

  it('export, then import the same file: nothing changes; a preview never writes; one bad row stops it all', async () => {
    const csv = (await t.admin('GET', '/admin/products/export.csv')).body;
    assert.match(csv, /^\uFEFFHandle,Title,Status/);
    const same = body<Row>(await t.admin('POST', '/admin/products/import', { csv, apply: false }));
    assert.deepEqual([same.errors, same.totals.add, same.totals.variants_added, same.totals.stock_changes, same.applied], [[], 0, 0, 0, false]);
    assert.ok(same.totals.update > 3);
    const before = (await t.ctx.db.query<Row>('SELECT count(*)::int AS n FROM products')).rows[0].n;
    const bad = ['Handle,Title,Price,Option 1,Value 1', 'new-one,New One,500,,', 'broken,Broken,,Size,M'].join('\n');
    const r = body<Row>(await t.admin('POST', '/admin/products/import', { csv: bad, apply: true }));
    assert.equal(r.applied, false);
    assert.match(r.errors[0].message, /needs a Price/);
    assert.equal(r.errors[0].row, 3);
    assert.equal((await t.ctx.db.query<Row>('SELECT count(*)::int AS n FROM products')).rows[0].n, before, 'nothing was written');
  });

  it('import: new products (single and with variants) with their organisers and opening stock; then stock changed by a count', async () => {
    const csv = [
      'Handle,Title,Status,Categories,Brand,Collection,Tags,Option 1,Value 1,Option 2,Value 2,SKU,Barcode,Price,Compare at,Cost,Track stock,Allow backorder,Stock,Photos',
      'imp-mug,Imported Mug,published,Imported Kitchen,Imported Potters,,"gift, clay",,,,,IMP-MUG,5901234123457,450,520,180,yes,no,12,https://example.com/mug.jpg',
      'imp-kurta,Imported Kurta,draft,Imported Clothing; Imported Kitchen,,Eid Edit,,Size,M,Colour,Navy,,,2200,,900,yes,no,4,',
      'imp-kurta,Imported Kurta,,,,,,Size,L,Colour,Navy,,,2300,,900,yes,yes,0,',
    ].join('\n');
    const look = body<Row>(await t.admin('POST', '/admin/products/import', { csv }));
    assert.deepEqual([look.errors, look.totals.add, look.totals.variants_added, look.applied], [[], 2, 3, false]);
    assert.deepEqual(look.made, { categories: ['Imported Kitchen', 'Imported Clothing'], collections: ['Eid Edit'], brands: ['Imported Potters'] });
    assert.equal((await t.ctx.db.query<Row>(`SELECT count(*)::int AS n FROM products WHERE handle = 'imp-mug'`)).rows[0].n, 0, 'the preview wrote nothing');
    const done = body<Row>(await t.admin('POST', '/admin/products/import', { csv, apply: true }));
    assert.equal(done.applied, true);
    const mug = body<Row>(await t.admin('GET', '/admin/products?q=Imported%20Mug')).products[0];
    assert.deepEqual([mug.status, mug.variants[0].sku, mug.variants[0].barcode, mug.variants[0].stock_on_hand, mug.variants[0].compare_at_price, mug.tags, mug.brand.name, mug.images[0].url],
      ['published', 'IMP-MUG', '5901234123457', 12, 520, ['gift', 'clay'], 'Imported Potters', 'https://example.com/mug.jpg']);
    const kurta = body<Row>(await t.admin('GET', '/admin/products?q=Imported%20Kurta')).products[0];
    assert.deepEqual([kurta.status, kurta.options.map((o: Row) => `${o.title}:${o.values.join('/')}`).join(' '), kurta.categories.length, kurta.collection.title],
      ['draft', 'Size:M/L Colour:Navy', 2, 'Eid Edit']);
    assert.deepEqual(kurta.variants.map((v: Row) => [v.title, v.price, v.stock_on_hand, v.allow_backorder, v.sku]),
      [['M / Navy', 2200, 4, false, 'IMPKUR-M-NAVY'], ['L / Navy', 2300, 0, true, 'IMPKUR-L-NAVY']]);
    // The shelf changed outside: a new number is a count, in the books; an unchanged one does nothing.
    const upd = ['Handle,SKU,Stock,Price', 'imp-mug,IMP-MUG,9,480', 'imp-kurta,IMPKUR-M-NAVY,6,'].join('\n');
    const u = body<Row>(await t.admin('POST', '/admin/products/import', { csv: upd, apply: true }));
    assert.deepEqual([u.totals.update, u.totals.stock_changes, u.products[0].stock[0]], [2, 2, { variant: 'Default', from: 12, to: 9 }]);
    const m2 = body<Row>(await t.admin('GET', `/admin/products/${mug.id}`)).product.variants[0];
    assert.deepEqual([m2.stock_on_hand, m2.price], [9, 480]);
    const moves = (await t.ctx.db.query<Row>(`SELECT delta, reason FROM stock_movements WHERE variant_id = $1 ORDER BY at`, [mug.variants[0].id])).rows;
    assert.deepEqual(moves.map((x) => [x.delta, x.reason]), [[12, 'opening'], [-3, 'count']]);
    const k2 = body<Row>(await t.admin('GET', `/admin/products/${kurta.id}`)).product.variants;
    assert.deepEqual(k2.map((v: Row) => v.stock_on_hand), [6, 0], 'the variant not in the file is left as it was');
  });

  it('import reads a Shopify export', async () => {
    const csv = ['Handle,Title,Body (HTML),Vendor,Option1 Name,Option1 Value,Variant SKU,Variant Price,Variant Inventory Qty,Variant Inventory Policy,Image Src',
      'shop-tee,Shop Tee,<p>Soft</p>,Shopify Brand,Size,S,ST-S,800,5,deny,https://example.com/a.jpg',
      'shop-tee,,,,,M,ST-M,800,2,continue,https://example.com/b.jpg'].join('\n');
    const r = body<Row>(await t.admin('POST', '/admin/products/import', { csv, apply: true }));
    assert.deepEqual([r.errors, r.applied], [[], true]);
    const p = body<Row>(await t.admin('GET', '/admin/products?q=Shop%20Tee')).products[0];
    assert.deepEqual([p.brand.name, p.images.length, p.variants.map((v: Row) => `${v.sku}:${v.stock_on_hand}:${v.allow_backorder}`)],
      ['Shopify Brand', 2, ['ST-S:5:false', 'ST-M:2:true']]);
  });

  it('custom pieces: pre-added or added by an order, matched by name, logged with what sold', async () => {
    const pre = body<Row>(await t.admin('POST', '/admin/custom-items', { title: 'Engraved Wooden Frame', price: 1500, image_url: 'https://example.com/frame.jpg', note: 'Teak' }));
    assert.equal((await t.admin('POST', '/admin/custom-items', { title: 'engraved wooden frame', price: 1 })).json().error, 'exists');
    const mk = async (items: Row[]) => body<Row>(await t.admin('POST', '/admin/orders', { source: 'phone', customer: { name: 'Custom', phone: '01755111333' },
      shipping: { address: 'Road 1, Dhanmondi', district: 'Dhaka' }, items, shipping_total: 0 })).order;
    const a = await mk([{ variant_id: null, title: 'ENGRAVED wooden frame', unit_price: 1600, quantity: 2 }]);
    const b = await mk([{ variant_id: null, title: 'Hand-painted Sign', unit_price: 900, quantity: 1 }]);
    const lines = (await t.ctx.db.query<Row>('SELECT order_id, custom_item_id, thumbnail FROM order_items WHERE order_id = ANY($1)', [[a.id, b.id]])).rows;
    assert.equal(lines.find((l) => l.order_id === a.id)!.custom_item_id, pre.id);
    assert.equal(lines.find((l) => l.order_id === a.id)!.thumbnail, 'https://example.com/frame.jpg');
    const log = body<Row>(await t.admin('GET', '/admin/custom-items')).items;
    const frame = log.find((x: Row) => x.id === pre.id);
    assert.deepEqual([frame.orders, frame.units, frame.revenue, frame.last_price], [1, 2, 3200, 1600]);
    const sign = log.find((x: Row) => x.title === 'Hand-painted Sign');
    assert.deepEqual([sign.price, sign.orders], [900, 1]);
    body(await t.admin('POST', `/admin/custom-items/${sign.id}`, { archived: true }));
    assert.ok(!body<Row>(await t.admin('GET', '/admin/custom-items')).items.some((x: Row) => x.id === sign.id));
    assert.ok(body<Row>(await t.admin('GET', '/admin/custom-items?archived=true')).items.some((x: Row) => x.id === sign.id));
  });
});

