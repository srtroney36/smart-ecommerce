-- Unallocated order lines: an order taken for stock that isn't on the shelf (a staff order, or a website order for a
-- product with backorder on) keeps the line with allocated = false and reserves nothing, so the shop's stock figures
-- stay true. The order waits in "to confirm" until the stock is allocated (reserved) once it comes in.
ALTER TABLE order_items ADD COLUMN allocated boolean NOT NULL DEFAULT true;
CREATE INDEX order_items_unallocated ON order_items (order_id) WHERE NOT allocated;
