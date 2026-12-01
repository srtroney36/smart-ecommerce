-- Selling: delivery zones, promotions, carts, and orders with their parcels, money, after-sales, flags and timeline.
--
-- ORDER STATUS (orders.status) is what staff move:   draft → pending → confirmed → completed, or cancelled.
--   draft      not placed yet: an order the AI proposed for approval, or a website order waiting for its online
--              payment (expires_at). Holds stock, is not in the processing queue.
--   pending    placed, waiting for a person to confirm it (Bangladesh COD shops phone the customer first).
--   confirmed  accepted; now packed, booked with a courier, shipped, delivered.
--   completed  delivered and paid (set automatically) — or closed by hand.
-- PAYMENT, FULFILMENT and RETURN status are DERIVED from the rows below (src/modules/orders/state.ts derive())
-- and stored only so lists can filter on them; nothing writes them except derive().

CREATE TABLE shipping_zones (
  id text PRIMARY KEY,
  name text NOT NULL,
  -- The districts this zone covers; an empty list is "everywhere else" (one such zone is the fallback).
  districts text[] NOT NULL DEFAULT '{}',
  base_fee numeric(14,2) NOT NULL DEFAULT 0,
  -- Added for every unit beyond the first across the whole order.
  per_extra_item_fee numeric(14,2) NOT NULL DEFAULT 0,
  -- Delivery is free when the subtotal reaches this (null: never).
  free_over numeric(14,2),
  -- Shown at checkout, e.g. "1-2 days".
  eta text,
  position integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true
);
INSERT INTO shipping_zones (id, name, districts, base_fee, per_extra_item_fee, eta, position) VALUES
  ('zone_inside_dhaka', 'Inside Dhaka', '{Dhaka}', 100, 50, '1-2 days', 0),
  ('zone_outside_dhaka', 'Outside Dhaka', '{}', 150, 50, '2-4 days', 1);

CREATE TABLE promotions (
  id text PRIMARY KEY,
  code text NOT NULL,
  description text,
  kind text NOT NULL CHECK (kind IN ('percent', 'fixed', 'free_shipping')),
  value numeric(14,2) NOT NULL DEFAULT 0,
  min_subtotal numeric(14,2) NOT NULL DEFAULT 0,
  -- A percent discount never takes off more than this (null: no cap).
  max_discount numeric(14,2),
  usage_limit integer,
  per_customer_limit integer,
  used_count integer NOT NULL DEFAULT 0,
  starts_at timestamptz,
  ends_at timestamptz,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX promotions_code ON promotions (upper(code));

CREATE TABLE carts (
  id text PRIMARY KEY,
  customer_id text REFERENCES customers(id) ON DELETE SET NULL,
  name text,
  phone text,
  email text,
  address text,
  area text,
  district text,
  note text,
  promo_code text,
  payment_method text,
  completed_order_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cart_items (
  id text PRIMARY KEY,
  cart_id text NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  variant_id text NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  quantity integer NOT NULL CHECK (quantity > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (cart_id, variant_id)
);

CREATE SEQUENCE order_display_id START 1001;

CREATE TABLE orders (
  id text PRIMARY KEY,
  display_id bigint NOT NULL UNIQUE DEFAULT nextval('order_display_id'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('draft', 'pending', 'confirmed', 'completed', 'cancelled')),
  payment_status text NOT NULL DEFAULT 'not_paid' CHECK (payment_status IN
    ('not_paid', 'awaiting', 'partially_paid', 'paid', 'partially_refunded', 'refunded', 'refund_due')),
  fulfillment_status text NOT NULL DEFAULT 'not_fulfilled' CHECK (fulfillment_status IN
    ('not_fulfilled', 'partially_fulfilled', 'fulfilled', 'partially_shipped', 'shipped',
     'partially_delivered', 'delivered', 'returned', 'cancelled')),
  return_status text CHECK (return_status IN ('partially_returned', 'returned')),

  -- HOW it was sold. ready_stock reserves and draws real stock (costed FIFO); pre_order and custom never touch
  -- stock and carry their own production cost, and pass through the production step after confirmation.
  order_type text NOT NULL DEFAULT 'ready_stock' CHECK (order_type IN ('ready_stock', 'pre_order', 'custom')),
  production_status text CHECK (production_status IN ('in_production', 'ready')),
  -- WHERE it came from, and WHO made it.
  source text NOT NULL DEFAULT 'website' CHECK (source IN
    ('website', 'webchat', 'messenger', 'instagram', 'whatsapp', 'facebook', 'phone', 'walk_in', 'other')),
  created_via text NOT NULL DEFAULT 'customer' CHECK (created_via IN ('customer', 'staff', 'ai')),
  conversation_id text,

  customer_id text REFERENCES customers(id) ON DELETE SET NULL,
  customer_name text NOT NULL,
  customer_phone text NOT NULL,
  customer_email text,
  shipping_address text NOT NULL,
  shipping_area text,
  shipping_district text NOT NULL,
  customer_note text,

  payment_method text NOT NULL DEFAULT 'cod' CHECK (payment_method IN ('cod', 'sslcommerz', 'bkash', 'bank', 'cash', 'other')),
  currency_code text NOT NULL DEFAULT 'bdt',
  subtotal numeric(14,2) NOT NULL DEFAULT 0,
  discount_total numeric(14,2) NOT NULL DEFAULT 0,
  -- What the customer is charged for delivery (revenue). What the courier charges US is on the parcel.
  shipping_total numeric(14,2) NOT NULL DEFAULT 0,
  total numeric(14,2) NOT NULL DEFAULT 0,
  paid_total numeric(14,2) NOT NULL DEFAULT 0,
  refunded_total numeric(14,2) NOT NULL DEFAULT 0,
  promo_code text,
  promotion_id text REFERENCES promotions(id) ON DELETE SET NULL,

  -- pre_order / custom: what making it cost (they have no stock batch to draw a cost from).
  production_cost numeric(14,2) NOT NULL DEFAULT 0,
  production_freight numeric(14,2) NOT NULL DEFAULT 0,

  -- Exchanges: the replacement is its own order (own parcel, own courier cost), linked both ways.
  replaces_order_id text REFERENCES orders(id) ON DELETE SET NULL,
  replaced_by_order_id text REFERENCES orders(id) ON DELETE SET NULL,

  -- Paused by staff (waiting for the customer, stock, ...): stays in its stage but is shown as on hold.
  on_hold boolean NOT NULL DEFAULT false,
  hold_reason text,

  placed_at timestamptz,
  confirmed_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz,
  cancel_reason text,
  -- A draft that waits for an online payment is cancelled (stock released) when this passes.
  expires_at timestamptz,
  created_by text,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- A mistaken order removed from the books (kept for recovery).
  deleted_at timestamptz
);
CREATE INDEX orders_status ON orders (status, placed_at) WHERE deleted_at IS NULL;
CREATE INDEX orders_customer ON orders (customer_id);
CREATE INDEX orders_phone ON orders (customer_phone);
CREATE INDEX orders_conversation ON orders (conversation_id);
CREATE INDEX orders_placed ON orders (placed_at DESC);

CREATE TABLE order_items (
  id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  -- Null for a custom (free-form) item: nothing in the catalog, never touches stock.
  variant_id text REFERENCES variants(id) ON DELETE SET NULL,
  product_id text REFERENCES products(id) ON DELETE SET NULL,
  title text NOT NULL,
  variant_title text,
  sku text,
  thumbnail text,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(14,2) NOT NULL CHECK (unit_price >= 0),
  compare_at_price numeric(14,2),
  -- Progress, derived from the parcels by derive().
  fulfilled_quantity integer NOT NULL DEFAULT 0,
  shipped_quantity integer NOT NULL DEFAULT 0,
  delivered_quantity integer NOT NULL DEFAULT 0,
  returned_quantity integer NOT NULL DEFAULT 0,
  position integer NOT NULL DEFAULT 0
);
CREATE INDEX order_items_order ON order_items (order_id, position);
CREATE INDEX order_items_variant ON order_items (variant_id);

-- A parcel. Usually one per order; a split shipment has several.
--   packed → (booked with a courier) → shipped → delivered
--   shipped → returning (refused / returned by the courier) → returned (received back: stock restored)
--   packed | shipped → cancelled
CREATE TABLE fulfillments (
  id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'packed' CHECK (status IN ('packed', 'shipped', 'delivered', 'returning', 'returned', 'cancelled')),
  courier text NOT NULL DEFAULT 'manual',
  consignment_id text,
  tracking_code text,
  tracking_url text,
  -- The courier's own words for where the parcel is, and our reading of them.
  courier_status text,
  courier_state text CHECK (courier_state IN ('pending', 'in_transit', 'delivered', 'returned', 'cancelled', 'unknown')),
  -- Something staff must look at (booking failed, partly delivered, on hold at the courier, ...).
  issue text,
  -- What the courier is asked to collect, and what it charges us to carry it.
  cod_amount numeric(14,2),
  courier_fee numeric(14,2) NOT NULL DEFAULT 0,
  note text,
  booked_at timestamptz,
  packed_at timestamptz NOT NULL DEFAULT now(),
  shipped_at timestamptz,
  delivered_at timestamptz,
  returning_at timestamptz,
  returned_at timestamptz,
  cancelled_at timestamptz,
  last_synced_at timestamptz,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX fulfillments_order ON fulfillments (order_id);
CREATE INDEX fulfillments_consignment ON fulfillments (courier, consignment_id);
CREATE INDEX fulfillments_open ON fulfillments (status) WHERE status IN ('packed', 'shipped', 'returning');

CREATE TABLE fulfillment_items (
  fulfillment_id text NOT NULL REFERENCES fulfillments(id) ON DELETE CASCADE,
  order_item_id text NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  quantity integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (fulfillment_id, order_item_id)
);

-- Money that actually moved for an order. paid_total / refunded_total and payment_status are derived from this.
CREATE TABLE order_transactions (
  id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('payment', 'refund')),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  method text NOT NULL CHECK (method IN ('cod', 'sslcommerz', 'bkash', 'nagad', 'bank', 'cash', 'card', 'other')),
  reference text,
  note text,
  provider_data jsonb,
  actor_id text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_transactions_order ON order_transactions (order_id);
CREATE UNIQUE INDEX order_transactions_reference ON order_transactions (method, reference) WHERE reference IS NOT NULL;

-- An online payment attempt (SSLCommerz, bKash): created at checkout, settled by the gateway's callback.
CREATE TABLE payment_sessions (
  id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  provider text NOT NULL,
  amount numeric(14,2) NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'cancelled')),
  provider_ref text,
  data jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX payment_sessions_order ON payment_sessions (order_id);

-- After a delivery: goods coming back from the customer. (A parcel that never reached the customer is a
-- returning / returned fulfilment instead.) Whose fault it was decides who bears the delivery cost.
CREATE TABLE order_returns (
  id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'received', 'cancelled')),
  reason text,
  fault text NOT NULL DEFAULT 'none' CHECK (fault IN ('customer', 'shop', 'courier', 'none')),
  items jsonb NOT NULL DEFAULT '[]',
  -- Received broken: the units come back into stock and are written off as damage in the same step.
  damaged boolean NOT NULL DEFAULT false,
  -- What bringing it back cost us, and what the customer paid toward that.
  return_shipping_cost numeric(14,2) NOT NULL DEFAULT 0,
  customer_paid numeric(14,2) NOT NULL DEFAULT 0,
  note text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  received_at timestamptz
);
CREATE INDEX order_returns_order ON order_returns (order_id);

-- Order care: something staff must come back to (not answering, address problem, payment to check, ...), with an
-- optional follow-up day. The types are a list in settings (orders.flag_types).
CREATE TABLE order_flags (
  id text PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  type text NOT NULL,
  note text,
  follow_up_on date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  source text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff', 'courier', 'ai', 'system')),
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_by text,
  resolved_at timestamptz,
  resolution_note text
);
CREATE INDEX order_flags_order ON order_flags (order_id);
CREATE INDEX order_flags_open ON order_flags (follow_up_on) WHERE status = 'open';

-- The order's timeline: every change, by whom (a person, the AI, a courier update, the system).
CREATE TABLE order_events (
  id bigserial PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  kind text NOT NULL,
  data jsonb NOT NULL DEFAULT '{}',
  actor_id text,
  actor_name text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order ON order_events (order_id, at);
