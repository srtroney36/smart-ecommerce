-- A second number to reach the customer on (also given to the courier), and when the tracking link was last sent
-- to the customer (by SMS and/or into their chat).
ALTER TABLE orders ADD COLUMN customer_alt_phone text, ADD COLUMN tracking_sent_at timestamptz;
ALTER TABLE customers ADD COLUMN alt_phone text;
