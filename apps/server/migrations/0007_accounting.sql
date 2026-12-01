-- The books: the money the business moved that orders cannot see.
--
-- RULE: sales revenue, customer payments, refunds, courier fees and production costs are NOT journaled here.
-- Orders already hold them (order_transactions, fulfillments.courier_fee, orders.production_cost); writing them
-- here too would count the same taka twice. This ledger owns partner capital, restock payments, fixed assets,
-- ad spend, packaging, salaries and running costs. Every figure on the Accounting dashboard is a SUM over this
-- table plus what orders know; no running balance is ever stored.

CREATE TABLE partners (
  id text PRIMARY KEY,
  name text NOT NULL,
  email text,
  phone text,
  joined_at date,
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ledger_entries (
  id text PRIMARY KEY,
  -- When the money actually moved (every period report keys off this, never created_at).
  entry_date date NOT NULL,
  -- Derived from the category (src/modules/accounting/categories.ts), never taken from the client.
  direction text NOT NULL CHECK (direction IN ('in', 'out')),
  category text NOT NULL CHECK (category IN (
    'capital_contribution', 'partner_drawing',          -- equity
    'inventory_purchase', 'fixed_asset',                -- asset (cash became something owned)
    'marketing', 'packaging', 'salary', 'contractor',   -- expense
    'rent_utilities', 'other_expense',
    'other_income'                                      -- income outside a sale
  )),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  description text,
  reference text,
  partner_id text REFERENCES partners(id) ON DELETE RESTRICT,
  -- Rows mirrored from a register (a restock batch, a fixed asset, an ad spend) carry their origin, so the
  -- register re-syncs or removes exactly its own row.
  source_type text NOT NULL DEFAULT 'manual' CHECK (source_type IN ('manual', 'restock', 'fixed_asset', 'marketing')),
  source_id text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_entries_date ON ledger_entries (entry_date);
CREATE INDEX ledger_entries_category ON ledger_entries (category);
CREATE UNIQUE INDEX ledger_entries_source ON ledger_entries (source_type, source_id) WHERE source_id IS NOT NULL;

-- Things the business owns (shelving, a camera). The cash that bought each is a mirrored ledger row; this table
-- only answers "what do we own" (net worth), so it is never added to cash.
CREATE TABLE fixed_assets (
  id text PRIMARY KEY,
  name text NOT NULL,
  category text NOT NULL DEFAULT 'equipment',
  purchase_date date NOT NULL,
  cost numeric(14,2) NOT NULL CHECK (cost >= 0),
  quantity integer NOT NULL DEFAULT 1,
  supplier text,
  notes text,
  is_disposed boolean NOT NULL DEFAULT false,
  disposed_at date,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Ad spend by platform and campaign (the cash is a mirrored 'marketing' ledger row).
CREATE TABLE marketing_spend (
  id text PRIMARY KEY,
  spend_date date NOT NULL,
  platform text NOT NULL DEFAULT 'facebook' CHECK (platform IN ('facebook', 'instagram', 'google', 'tiktok', 'youtube', 'influencer', 'print', 'other')),
  campaign text,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  -- Optional results, typed in from the ad manager, for cost-per-message / cost-per-order.
  messages integer,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX marketing_spend_date ON marketing_spend (spend_date);
