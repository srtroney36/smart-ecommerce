-- Delivery and billing addresses.
-- A customer's saved address can be their default for delivery (is_default), for billing (is_default_billing), or
-- both; until now an address was simply "the default", so it becomes the default for both.
-- Every order records its billing address too: the delivery address unless a different one was given
-- (billing_same_as_shipping = false, and the billing_* columns hold it).
ALTER TABLE customer_addresses ADD COLUMN is_default_billing boolean NOT NULL DEFAULT false;
UPDATE customer_addresses SET is_default_billing = is_default;
ALTER TABLE orders
  ADD COLUMN billing_same_as_shipping boolean NOT NULL DEFAULT true,
  ADD COLUMN billing_name text,
  ADD COLUMN billing_phone text,
  ADD COLUMN billing_address text,
  ADD COLUMN billing_area text,
  ADD COLUMN billing_district text;
