-- Custom pieces (made for an order, not kept in the catalog): a light log in Products. Each one is a name and a
-- usual price (a photo, a cost and a note if wanted); added ahead of time, or by an order that has one. An order's
-- custom line points at its piece, so the log says how often each was ordered, for how much, and when last.
CREATE TABLE custom_items (
  id text PRIMARY KEY,
  title text NOT NULL,
  price numeric(14,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  cost_price numeric(14,2) CHECK (cost_price IS NULL OR cost_price >= 0),
  image_url text,
  note text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE UNIQUE INDEX custom_items_title ON custom_items (lower(title)) WHERE archived_at IS NULL;

ALTER TABLE order_items ADD COLUMN custom_item_id text REFERENCES custom_items(id) ON DELETE SET NULL;
CREATE INDEX order_items_custom ON order_items (custom_item_id) WHERE custom_item_id IS NOT NULL;

-- What was sold so far goes in the log: one piece per name, at the price it last sold for.
INSERT INTO custom_items (id, title, price, created_at)
SELECT 'custom_' || substr(md5(k), 1, 22), title, price, first_at FROM (
  SELECT lower(trim(i.title)) AS k, (array_agg(trim(i.title) ORDER BY o.created_at DESC))[1] AS title,
    (array_agg(i.unit_price ORDER BY o.created_at DESC))[1] AS price, min(o.created_at) AS first_at
  FROM order_items i JOIN orders o ON o.id = i.order_id
  WHERE i.variant_id IS NULL AND i.product_id IS NULL AND o.deleted_at IS NULL AND trim(i.title) <> ''
  GROUP BY lower(trim(i.title))
) x;
UPDATE order_items i SET custom_item_id = c.id FROM custom_items c
WHERE i.variant_id IS NULL AND i.product_id IS NULL AND lower(trim(i.title)) = lower(c.title) AND c.archived_at IS NULL;
