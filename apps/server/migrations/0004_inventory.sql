-- Stock and its cost.
--
-- stock_movements is THE stock ledger: every unit in or out is a row (restock, sale, return, damage, count
-- correction, ...). variants.stock_on_hand is kept equal to SUM(delta) by src/modules/inventory/stock.ts in the
-- same transaction, and Stock health checks the two still agree.
--
-- stock_batches are FIFO cost layers: what a delivery of goods cost per unit, landed (freight spread in). They
-- hold only receipt facts; what is left of each batch is DERIVED by replaying sales and write-offs against them in
-- date order (src/modules/inventory/fifo.ts), never stored, so the books can always be recomputed.

CREATE TABLE suppliers (
  id text PRIMARY KEY,
  name text NOT NULL,
  phone text,
  note text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE stock_batches (
  id text PRIMARY KEY,
  variant_id text NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  received_at timestamptz NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_cost numeric(14,2) NOT NULL DEFAULT 0,
  freight_total numeric(14,2) NOT NULL DEFAULT 0,
  -- (unit_cost * quantity + freight_total) / quantity, fixed at receipt.
  landed_unit_cost numeric(14,4) NOT NULL DEFAULT 0,
  -- restock: bought (a cash row in the ledger); opening: stock the shop started with; found: a count found extra.
  source text NOT NULL DEFAULT 'restock' CHECK (source IN ('restock', 'opening', 'found')),
  supplier_id text REFERENCES suppliers(id) ON DELETE SET NULL,
  supplier_name text,
  note text,
  -- The cash-book row a restock paid with (accounting, 0007); null for opening / found.
  ledger_entry_id text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_batches_variant ON stock_batches (variant_id, received_at);

CREATE TABLE stock_movements (
  id text PRIMARY KEY,
  variant_id text NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  delta integer NOT NULL CHECK (delta <> 0),
  reason text NOT NULL CHECK (reason IN (
    'restock', 'opening', 'found',      -- in, with a batch
    'sale',                             -- out: an order's parcel left (shipped / handed over)
    'sale_reversed',                    -- in: a parcel came back (returned / RTO received)
    'return',                           -- in: goods a customer returned after delivery
    'damage', 'shrinkage', 'count',     -- out: written off / counted short
    'adjustment'                        -- either way: a plain correction (no cost layer)
  )),
  ref_type text,
  ref_id text,
  note text,
  actor_id text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_movements_variant ON stock_movements (variant_id, at);
CREATE INDEX stock_movements_ref ON stock_movements (ref_type, ref_id);

-- Units promised to open orders that have not left yet. variants.stock_reserved = SUM(quantity).
CREATE TABLE stock_reservations (
  order_item_id text PRIMARY KEY,
  variant_id text NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  order_id text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_reservations_variant ON stock_reservations (variant_id);
CREATE INDEX stock_reservations_order ON stock_reservations (order_id);
