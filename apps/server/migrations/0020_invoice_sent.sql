-- When the invoice link was last sent to the customer (SMS and/or their chat), as tracking_sent_at does for tracking.
ALTER TABLE orders ADD COLUMN invoice_sent_at timestamptz;
