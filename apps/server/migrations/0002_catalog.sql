-- Catalog: products and their variants, categories, collections, brands.
--
-- Stock lives on the variant (stock_on_hand / stock_reserved), kept in step with the stock ledger
-- (stock_movements, 0004) by one function in the same transaction. One shop, one stock location: the
-- inventory-item / level / location layering of bigger platforms is left out on purpose.

CREATE TABLE brands (
  id text PRIMARY KEY,
  name text NOT NULL,
  handle text NOT NULL UNIQUE,
  logo_url text,
  description text,
  website text,
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE categories (
  id text PRIMARY KEY,
  parent_id text REFERENCES categories(id) ON DELETE SET NULL,
  name text NOT NULL,
  handle text NOT NULL UNIQUE,
  description text,
  image_url text,
  position integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX categories_parent ON categories (parent_id, position);

CREATE TABLE collections (
  id text PRIMARY KEY,
  title text NOT NULL,
  handle text NOT NULL UNIQUE,
  description text,
  image_url text,
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE products (
  id text PRIMARY KEY,
  title text NOT NULL,
  handle text NOT NULL UNIQUE,
  subtitle text,
  -- Markdown.
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  thumbnail text,
  brand_id text REFERENCES brands(id) ON DELETE SET NULL,
  collection_id text REFERENCES collections(id) ON DELETE SET NULL,
  product_type text,
  tags text[] NOT NULL DEFAULT '{}',
  model_number text,
  -- Sold before it exists (made to order): orders for it are pre-orders and never touch stock.
  is_made_to_order boolean NOT NULL DEFAULT false,
  is_featured boolean NOT NULL DEFAULT false,
  seo_title text,
  seo_description text,
  -- What the AI sales agent should know beyond the description: selling points, who it is for, FAQs, notes,
  -- similar_for (other brands' items it can stand in for). Shape: src/modules/catalog/schemas.ts AiNotes.
  ai_notes jsonb NOT NULL DEFAULT '{}',
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX products_status ON products (status) WHERE deleted_at IS NULL;
CREATE INDEX products_brand ON products (brand_id);
CREATE INDEX products_collection ON products (collection_id);
CREATE INDEX products_search ON products USING gin (to_tsvector('simple', title || ' ' || coalesce(subtitle, '') || ' ' || coalesce(model_number, '')));

CREATE TABLE product_categories (
  product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  category_id text NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (product_id, category_id)
);
CREATE INDEX product_categories_category ON product_categories (category_id);

CREATE TABLE product_images (
  id text PRIMARY KEY,
  product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  url text NOT NULL,
  alt text,
  position integer NOT NULL DEFAULT 0
);
CREATE INDEX product_images_product ON product_images (product_id, position);

-- Option names and their values (Size: S, M, L). A variant picks one value per option (variants.options).
CREATE TABLE product_options (
  id text PRIMARY KEY,
  product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  title text NOT NULL,
  values text[] NOT NULL DEFAULT '{}',
  position integer NOT NULL DEFAULT 0
);
CREATE INDEX product_options_product ON product_options (product_id, position);

CREATE TABLE variants (
  id text PRIMARY KEY,
  product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'Default',
  sku text,
  barcode text,
  options jsonb NOT NULL DEFAULT '{}',
  price numeric(14,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  compare_at_price numeric(14,2) CHECK (compare_at_price IS NULL OR compare_at_price >= 0),
  -- The fallback unit cost: used for cost of goods only when the variant has no stock batches (FIFO layers, 0004).
  -- A shop that never records restocks still gets a profit figure; one that does gets FIFO, with no mode switch.
  cost_price numeric(14,2) NOT NULL DEFAULT 0 CHECK (cost_price >= 0),
  manage_inventory boolean NOT NULL DEFAULT true,
  allow_backorder boolean NOT NULL DEFAULT false,
  stock_on_hand integer NOT NULL DEFAULT 0,
  stock_reserved integer NOT NULL DEFAULT 0 CHECK (stock_reserved >= 0),
  low_stock_threshold integer NOT NULL DEFAULT 3,
  weight_grams integer,
  image_url text,
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX variants_product ON variants (product_id, position);
CREATE UNIQUE INDEX variants_sku ON variants (lower(sku)) WHERE sku IS NOT NULL AND deleted_at IS NULL;
