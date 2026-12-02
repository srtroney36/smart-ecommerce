-- Returns and exchanges, started from a flagged order (or the order page).
--   kind            what happened: the customer wants to return it, we sent the wrong item, it arrived damaged
--   write_off       when it arrives, it's written off as a loss (damaged goods)
--   refund_amount   refunded when it's back with us (0: nothing planned, or refunded already)
--   replacement     the order sending the right / a new item out (an exchange), linked both ways
ALTER TABLE order_returns
  ADD COLUMN kind text NOT NULL DEFAULT 'other' CHECK (kind IN ('unwanted', 'wrong_item', 'damaged', 'other')),
  ADD COLUMN write_off boolean NOT NULL DEFAULT false,
  ADD COLUMN refund_amount numeric(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN refund_method text,
  ADD COLUMN replacement_order_id text REFERENCES orders(id) ON DELETE SET NULL;
CREATE INDEX order_returns_open ON order_returns (order_id) WHERE status = 'requested';

-- Money the shop keeps on an order that didn't go through: what a customer paid at the door before refusing it (the
-- delivery charge, say). It is not owed back, so a cancelled order holding only this much is not "refund due".
ALTER TABLE orders ADD COLUMN kept_amount numeric(14,2) NOT NULL DEFAULT 0;

-- The new flag type, for shops whose flag list is already saved (new shops get it from the defaults).
UPDATE settings
SET value = jsonb_set(value, '{flag_types}', (value->'flag_types') || '[{"key": "customer_return", "name": "Customer wants to return"}]'::jsonb)
WHERE key = 'orders' AND jsonb_typeof(value->'flag_types') = 'array'
  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(value->'flag_types') t WHERE t->>'key' = 'customer_return');
