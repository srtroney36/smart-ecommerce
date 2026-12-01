-- A short label for the zone's delivery-charge button in the order form (e.g. DHAKA, SUB-URB, OUTSIDE).
-- Empty: the button uses the zone's name.
ALTER TABLE shipping_zones ADD COLUMN button_label text NOT NULL DEFAULT '';
