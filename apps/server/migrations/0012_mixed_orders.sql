-- A mixed order: ready-stock items (taken off the shelf) and custom pieces (made for the order) in one order.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_order_type_check;
ALTER TABLE orders ADD CONSTRAINT orders_order_type_check CHECK (order_type IN ('ready_stock', 'pre_order', 'custom', 'mixed'));
