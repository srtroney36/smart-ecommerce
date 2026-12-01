// npm run seed: a small demo store (categories, products with stock, a homepage, pages, a promotion) so the
// storefront and admin have something to show. Safe to run on an empty store only.
import { ensureSystemRoles } from '../auth/staff.ts';
import { newId } from '../lib/ids.ts';
import { createProduct } from '../modules/catalog/service.ts';
import { openDb } from './db.ts';

const { db } = await openDb();
const has = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM products')).rows[0].n;
if (has) {
  console.log('the store already has products: nothing seeded');
  await db.close();
  process.exit(0);
}

const img = (seed: string) => `https://picsum.photos/seed/${seed}/800/800`;
await db.tx(async (tx) => {
  await ensureSystemRoles(tx);
  const cats: Record<string, string> = {};
  for (const [i, [name, handle]] of [['Vases & Pots', 'vases'], ['Wall Decor', 'wall-decor'], ['Lighting', 'lighting'], ['Textiles', 'textiles']].entries()) {
    cats[handle] = newId('category');
    await tx.query('INSERT INTO categories (id, name, handle, position, image_url) VALUES ($1, $2, $3, $4, $5)', [cats[handle], name, handle, i, img(handle)]);
  }
  const col = newId('collection');
  await tx.query(`INSERT INTO collections (id, title, handle) VALUES ($1, 'New Arrivals', 'new-arrivals')`, [col]);
  const brand = newId('brand');
  await tx.query(`INSERT INTO brands (id, name, handle) VALUES ($1, 'Studio Mati', 'studio-mati')`, [brand]);

  const products = [
    { title: 'Terracotta Bud Vase', cat: 'vases', price: 850, cost: 380, stock: 24, opts: null, made: false },
    { title: 'Ceramic Table Vase', cat: 'vases', price: 1650, cost: 720, stock: 0, opts: { title: 'Colour', values: ['Ivory', 'Sage', 'Charcoal'] }, made: false },
    { title: 'Jute Wall Hanging', cat: 'wall-decor', price: 1250, cost: 520, stock: 12, opts: null, made: false },
    { title: 'Brass Table Lamp', cat: 'lighting', price: 4200, cost: 2300, stock: 6, opts: null, made: false },
    { title: 'Handwoven Cushion Cover', cat: 'textiles', price: 690, cost: 260, stock: 40, opts: { title: 'Size', values: ['16x16', '18x18'] }, made: false },
    { title: 'Custom Name Plate', cat: 'wall-decor', price: 1800, cost: 900, stock: 0, opts: null, made: true },
  ];
  for (const p of products) {
    const handle = p.title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const variants = p.opts
      ? p.opts.values.map((v, i) => ({ title: v, options: { [p.opts!.title]: v }, price: p.price + i * 50, cost_price: p.cost, manage_inventory: true, allow_backorder: false,
        low_stock_threshold: 3, initial_stock: p.title.startsWith('Ceramic') ? (i === 0 ? 8 : 4) : Math.round(p.stock / p.opts!.values.length) }))
      : [{ title: 'Default', options: {}, price: p.price, cost_price: p.cost, manage_inventory: !p.made, allow_backorder: false, low_stock_threshold: 3, initial_stock: p.stock }];
    await createProduct(tx, {
      title: p.title, handle, description: `A ${p.title.toLowerCase()} made by hand in Bangladesh. Every piece is a little different.`, status: 'published',
      brand_id: brand, collection_id: col, category_ids: [cats[p.cat]], tags: [], is_made_to_order: p.made, is_featured: true,
      ai_notes: { selling_points: ['Handmade', 'Gift-ready packaging'], for_whom: 'Anyone decorating a home or looking for a gift', faqs: [], similar_for: [], notes: '' },
      images: [{ url: img(handle), alt: p.title }], options: p.opts ? [p.opts] : [], variants,
    }, null);
  }

  const hero = newId('section');
  await tx.query(`INSERT INTO home_sections (id, title, type, layout, position) VALUES ($1, 'Hero', 'hero_carousel', 'full_width', 0)`, [hero]);
  await tx.query(`INSERT INTO home_slides (id, section_id, image_url, heading, subheading, cta_label, cta_link, position) VALUES ($1, $2, $3, 'Made by hand, made for home', 'New arrivals every week', 'Shop now', '/store', 0)`,
    [newId('slide'), hero, 'https://picsum.photos/seed/hero/1600/700']);
  await tx.query(`INSERT INTO home_sections (id, title, type, layout, position, settings) VALUES ($1, 'Shop by category', 'featured_categories', 'grid', 1, '{}')`, [newId('section')]);
  await tx.query(`INSERT INTO home_sections (id, title, type, layout, position, settings) VALUES ($1, 'Featured', 'product_showcase', 'grid_4', 2, '{"source":"featured","limit":8,"heading":"Featured"}')`, [newId('section')]);
  for (const [i, [slug, title, content]] of [
    ['about-us', 'About us', 'We are a small studio making home decor by hand.'],
    ['shipping', 'Shipping', 'Inside Dhaka 1-2 days, outside Dhaka 2-4 days. Cash on delivery everywhere.'],
    ['returns', 'Returns & exchanges', 'Received something damaged or wrong? Message us within 3 days with a photo and we will sort it out.'],
    ['privacy', 'Privacy policy', 'We use your details only to deliver your order.'],
    ['terms', 'Terms', 'Prices are in BDT and include VAT.'],
  ].entries()) {
    await tx.query('INSERT INTO pages (id, slug, title, content, position) VALUES ($1, $2, $3, $4, $5)', [newId('page'), slug, title, content, i]);
  }
  await tx.query(`INSERT INTO promotions (id, code, kind, value, min_subtotal) VALUES ($1, 'WELCOME10', 'percent', 10, 1000)`, [newId('promotion')]);
  await tx.query(`INSERT INTO settings (key, value) VALUES ('store', $1) ON CONFLICT (key) DO NOTHING`,
    [JSON.stringify({ name: 'Mati Home', tagline: 'Handmade home decor', order_phone: '01700000000', hotline: '01700000000' })]);
  await tx.query(`INSERT INTO settings (key, value) VALUES ('ai', $1) ON CONFLICT (key) DO NOTHING`,
    [JSON.stringify({ what_we_sell: 'handmade home decor: vases, wall decor, lamps and textiles', assistant_name: 'Mitu' })]);
});
console.log('demo store seeded');
await db.close();
