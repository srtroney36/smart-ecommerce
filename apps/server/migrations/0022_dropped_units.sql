-- Units taken off an order after they came back undelivered while the rest of it was delivered (a split order, one
-- parcel refused): no longer to be sent, and no longer charged for. What's left to pack is quantity - dropped - packed.
ALTER TABLE order_items ADD COLUMN dropped_quantity integer NOT NULL DEFAULT 0 CHECK (dropped_quantity >= 0);
ALTER TABLE order_items ADD CONSTRAINT order_items_dropped_le_quantity CHECK (dropped_quantity <= quantity);
