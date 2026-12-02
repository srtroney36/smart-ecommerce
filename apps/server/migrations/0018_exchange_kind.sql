-- A return can now be an exchange the customer asked for (same product in better shape, another colour or size, or
-- another product altogether).
ALTER TABLE order_returns DROP CONSTRAINT IF EXISTS order_returns_kind_check;
ALTER TABLE order_returns ADD CONSTRAINT order_returns_kind_check CHECK (kind IN ('unwanted', 'wrong_item', 'damaged', 'exchange', 'other'));
