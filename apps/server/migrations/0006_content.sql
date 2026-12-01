-- Storefront content: the homepage builder, the blog, editable pages (about, policies, FAQ), product reviews.

CREATE TABLE home_sections (
  id text PRIMARY KEY,
  title text NOT NULL,
  type text NOT NULL CHECK (type IN ('hero_carousel', 'featured_categories', 'product_showcase', 'brand_showcase',
    'review_showcase', 'banner', 'rich_text')),
  layout text NOT NULL DEFAULT 'default',
  position integer NOT NULL DEFAULT 0,
  is_enabled boolean NOT NULL DEFAULT true,
  -- Per type: which products (collection / category / ids / newest / featured), how many, headings, colours.
  settings jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE home_slides (
  id text PRIMARY KEY,
  section_id text NOT NULL REFERENCES home_sections(id) ON DELETE CASCADE,
  image_url text NOT NULL,
  mobile_image_url text,
  heading text,
  subheading text,
  cta_label text,
  cta_link text,
  position integer NOT NULL DEFAULT 0
);
CREATE INDEX home_slides_section ON home_slides (section_id, position);

CREATE TABLE blog_categories (
  id text PRIMARY KEY,
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  description text,
  position integer NOT NULL DEFAULT 0
);

CREATE TABLE blog_posts (
  id text PRIMARY KEY,
  title text NOT NULL,
  slug text NOT NULL UNIQUE,
  excerpt text,
  -- Markdown.
  content text NOT NULL DEFAULT '',
  cover_image text,
  author_name text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  -- A published post shows once this has passed (so a post can be scheduled).
  published_at timestamptz,
  category_ids text[] NOT NULL DEFAULT '{}',
  seo_title text,
  seo_description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX blog_posts_published ON blog_posts (status, published_at DESC);

-- About us, contact, FAQ, shipping, returns, privacy, terms ...: one editable page each, Markdown.
CREATE TABLE pages (
  id text PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  title text NOT NULL,
  content text NOT NULL DEFAULT '',
  is_published boolean NOT NULL DEFAULT true,
  show_in_footer boolean NOT NULL DEFAULT true,
  position integer NOT NULL DEFAULT 0,
  seo_description text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Anyone may review (most buyers are guests); nothing shows until a person approves it.
CREATE TABLE product_reviews (
  id text PRIMARY KEY,
  product_id text NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  customer_id text REFERENCES customers(id) ON DELETE SET NULL,
  -- Set when the reviewer's phone matches a delivered order for this product.
  is_verified_buyer boolean NOT NULL DEFAULT false,
  author_name text NOT NULL,
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  title text,
  content text NOT NULL,
  images text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reply text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX product_reviews_product ON product_reviews (product_id, status);
