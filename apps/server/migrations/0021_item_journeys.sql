-- A product's journey through a return or exchange, per item:
--   order_items.replaces_item_id    on a replacement order, the original order's item this one replaces
--   fulfillment_items.damaged_quantity   a parcel that came back: how many of the item were written off as damaged
-- (Returns keep the same per line in their items JSON: {order_item_id, quantity, variant_id?, damaged?}.)
ALTER TABLE order_items ADD COLUMN replaces_item_id text;
ALTER TABLE fulfillment_items ADD COLUMN damaged_quantity integer NOT NULL DEFAULT 0 CHECK (damaged_quantity >= 0);
CREATE INDEX order_items_replaces_item ON order_items (replaces_item_id) WHERE replaces_item_id IS NOT NULL;
