-- When the customer wants it: early (as soon as possible, ahead of the rest), later (not now; optionally not before a
-- day), or on a specific day. Null: the usual. The day is a shop calendar day, YYYY-MM-DD.
ALTER TABLE orders
  ADD COLUMN delivery_timing text CHECK (delivery_timing IN ('early', 'later', 'on_date')),
  ADD COLUMN delivery_date text CHECK (delivery_date ~ '^\d{4}-\d{2}-\d{2}$');
