import { z } from 'zod';

const handle = z.string().trim().toLowerCase().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'lowercase letters, digits and dashes').max(100);
const money = z.number().min(0).max(1e9);
const optText = (max: number) => z.string().trim().max(max).nullable().optional();

// What the AI sales agent should know about a product beyond its description.
export const AiNotes = z.object({
  selling_points: z.array(z.string().trim().min(1).max(300)).max(10).default([]),
  for_whom: z.string().trim().max(500).default(''),
  faqs: z.array(z.object({ q: z.string().trim().min(1).max(300), a: z.string().trim().min(1).max(1000) })).max(20).default([]),
  // Other brands' items this can stand in for ("CeraVe moisturising cream"), so a photo of one finds it.
  similar_for: z.array(z.string().trim().min(1).max(200)).max(20).default([]),
  notes: z.string().trim().max(2000).default(''),
}).partial();

export const VariantInput = z.object({
  id: z.string().optional(),
  title: z.string().trim().min(1).max(200).default('Default'),
  sku: optText(80),
  barcode: optText(80),
  options: z.record(z.string(), z.string()).default({}),
  price: money,
  compare_at_price: money.nullable().optional(),
  cost_price: money.default(0),
  manage_inventory: z.boolean().default(true),
  allow_backorder: z.boolean().default(false),
  low_stock_threshold: z.number().int().min(0).max(100000).default(3),
  weight_grams: z.number().int().min(0).max(1e7).nullable().optional(),
  image_url: optText(2000),
  // Only on create: the opening stock (recorded as an "opening" movement, with a batch at cost_price).
  initial_stock: z.number().int().min(0).max(1e7).optional(),
});

export const ProductInput = z.object({
  title: z.string().trim().min(1).max(300),
  handle: handle.optional(),
  subtitle: optText(300),
  description: z.string().max(50000).default(''),
  status: z.enum(['draft', 'published', 'archived']).default('draft'),
  thumbnail: optText(2000),
  brand_id: z.string().nullable().optional(),
  collection_id: z.string().nullable().optional(),
  category_ids: z.array(z.string()).max(30).default([]),
  product_type: optText(100),
  tags: z.array(z.string().trim().min(1).max(50)).max(30).default([]),
  model_number: optText(100),
  is_made_to_order: z.boolean().default(false),
  is_featured: z.boolean().default(false),
  seo_title: optText(200),
  seo_description: optText(500),
  ai_notes: AiNotes.default({}),
  images: z.array(z.object({ url: z.string().trim().min(1).max(2000), alt: optText(300) })).max(30).default([]),
  options: z.array(z.object({ title: z.string().trim().min(1).max(60), values: z.array(z.string().trim().min(1).max(60)).min(1).max(50) })).max(5).default([]),
  variants: z.array(VariantInput).min(1).max(200),
});
export type ProductInput = z.infer<typeof ProductInput>;

// An update: every field optional; variants, when given, are the complete list (missing ones are removed).
export const ProductPatch = ProductInput.partial();

export const CategoryInput = z.object({
  name: z.string().trim().min(1).max(120), handle: handle.optional(), parent_id: z.string().nullable().optional(),
  description: optText(2000), image_url: optText(2000), position: z.number().int().default(0), is_active: z.boolean().default(true),
});
export const CollectionInput = z.object({
  title: z.string().trim().min(1).max(120), handle: handle.optional(), description: optText(2000), image_url: optText(2000), position: z.number().int().default(0),
});
export const BrandInput = z.object({
  name: z.string().trim().min(1).max(120), handle: handle.optional(), logo_url: optText(2000), description: optText(2000),
  website: optText(500), position: z.number().int().default(0),
});
