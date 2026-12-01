-- Settling an order: once it is delivered (or back with us), staff enter what the courier actually charged, and the
-- order is settled. A charge the courier itself stated when booking is already confirmed, so such an order settles
-- on its own when delivered.
ALTER TABLE orders ADD COLUMN settled_at timestamptz;
ALTER TABLE fulfillments ADD COLUMN fee_confirmed boolean NOT NULL DEFAULT false;
CREATE INDEX orders_settled ON orders (settled_at) WHERE settled_at IS NOT NULL;
