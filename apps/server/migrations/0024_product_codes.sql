-- SKUs and barcodes, set up properly: a barcode belongs to one variant (like a SKU), and barcodes made here come
-- from a counter, in the in-store range (EAN-13 starting 20: never clashes with a manufacturer's code).
-- (The index only when no two variants already share a barcode, so this never stops a start; the app checks too.)
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM variants WHERE barcode IS NOT NULL AND deleted_at IS NULL GROUP BY barcode HAVING count(*) > 1) THEN
    CREATE UNIQUE INDEX variants_barcode ON variants (barcode) WHERE barcode IS NOT NULL AND deleted_at IS NULL;
  END IF;
END $$;
CREATE SEQUENCE barcode_seq START 1;
