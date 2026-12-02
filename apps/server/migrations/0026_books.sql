-- The books, made standalone: real money in real places.
--
-- Cash is no longer inferred from orders. It is what the business actually holds, in named accounts (cash in hand,
-- bank, bKash), and it moves only when somebody records money moving: a courier payout landing in the bank, a
-- partner's capital, a salary, a restock. Orders feed accounting in one direction only, and read-only: profit and
-- revenue come from them (the same report as Sales Insights), and so does what each courier owes us. Nothing here
-- ever writes to an order.
--
-- Still true from 0007: balances are never stored. Every figure is a SUM over these rows.

CREATE TABLE accounts (
  id text PRIMARY KEY,
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'cash' CHECK (kind IN ('cash', 'bank', 'mobile')),
  -- Where an entry goes when none is chosen.
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX accounts_one_default ON accounts (is_default) WHERE is_default;
INSERT INTO accounts (id, name, kind, is_default) VALUES
  ('acc_cash', 'Cash in hand', 'cash', true), ('acc_bank', 'Bank', 'bank', false), ('acc_bkash', 'bKash', 'mobile', false);

CREATE TABLE employees (
  id text PRIMARY KEY,
  name text NOT NULL,
  role text,
  phone text,
  monthly_salary numeric(14,2) NOT NULL DEFAULT 0 CHECK (monthly_salary >= 0),
  joined_at date,
  notes text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- New kinds of money movement, and the account each one moved through.
ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_category_check;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_category_check CHECK (category IN (
  'opening_balance',                                    -- what an account held when the books started
  'capital_contribution', 'partner_drawing',            -- equity
  'sales_receipt', 'courier_payout',                    -- money from sales reaching an account (not income itself: orders hold revenue)
  'inventory_purchase', 'supplier_advance', 'fixed_asset',  -- asset (cash became something owned or prepaid)
  'marketing', 'packaging', 'salary', 'contractor',     -- expense
  'rent_utilities', 'other_expense', 'adjustment_out',
  'other_income', 'adjustment_in',                      -- income outside a sale
  'transfer'                                            -- between our own accounts: moves money, earns and costs nothing
));
ALTER TABLE ledger_entries DROP CONSTRAINT ledger_entries_source_type_check;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_entries_source_type_check CHECK (source_type IN ('manual', 'restock', 'fixed_asset', 'marketing', 'courier_payout'));

ALTER TABLE ledger_entries
  -- NULL only for an advance paid before the books started (it moved no account we track).
  ADD COLUMN account_id text REFERENCES accounts(id) ON DELETE RESTRICT,
  ADD COLUMN supplier_id text REFERENCES suppliers(id) ON DELETE SET NULL,
  ADD COLUMN employee_id text REFERENCES employees(id) ON DELETE RESTRICT,
  -- The month a salary is for, "2026-12".
  ADD COLUMN period text,
  -- The two rows of one transfer between accounts.
  ADD COLUMN transfer_group text;
UPDATE ledger_entries SET account_id = 'acc_cash' WHERE account_id IS NULL;
CREATE INDEX ledger_entries_account ON ledger_entries (account_id);
CREATE INDEX ledger_entries_employee ON ledger_entries (employee_id) WHERE employee_id IS NOT NULL;

-- What a restock used of the advance already paid to that supplier (the rest is paid in cash at receipt).
ALTER TABLE stock_batches ADD COLUMN advance_applied numeric(14,2) NOT NULL DEFAULT 0 CHECK (advance_applied >= 0);
-- Equipment that came with the business (owned at the start): counts toward net worth, moved no cash.
ALTER TABLE fixed_assets ADD COLUMN is_opening boolean NOT NULL DEFAULT false;

-- Courier wallets. The money sits in the courier's app until it is cashed out to our bank. What a courier owes us is
--   opening balance + what its delivered parcels were worth (COD collected less its fee) - payouts + corrections.
CREATE TABLE courier_payouts (
  id text PRIMARY KEY,
  courier text NOT NULL,
  paid_date date NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  account_id text NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  reference text,
  note text,
  -- The consignments the courier's statement says this payment cleared.
  consignments text[] NOT NULL DEFAULT '{}',
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX courier_payouts_courier ON courier_payouts (courier, paid_date);

CREATE TABLE courier_opening (
  courier text PRIMARY KEY,
  amount numeric(14,2) NOT NULL
);

-- A correction to what a courier owes: a deduction we did not expect (a return charge), a bonus, or the gap found
-- when the balance in the courier's app is compared with ours. Signed: negative means the courier owes us less.
CREATE TABLE courier_adjustments (
  id text PRIMARY KEY,
  courier text NOT NULL,
  adj_date date NOT NULL,
  amount numeric(14,2) NOT NULL CHECK (amount <> 0),
  note text,
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX courier_adjustments_courier ON courier_adjustments (courier, adj_date);

-- One row: when the books start. Reports and courier balances count from this day.
CREATE TABLE books_config (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  start_date date
);
INSERT INTO books_config (id) VALUES (1);
