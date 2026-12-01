-- Customers: ONE record per person, whether they bought on the website, were taken over the phone, or wrote on
-- Messenger, Instagram, WhatsApp or the website chat. Orders and inbox conversations both point here, so a
-- customer's page shows every order and every chat together.
--
-- The phone is the main key in Bangladesh (COD, couriers, OTP): stored normalised as 01XXXXXXXXX
-- (src/lib/phone.ts). A customer without an account (has_account = false) can still have orders and chats.

CREATE TABLE customers (
  id text PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  phone text,
  email text,
  password_hash text,
  google_sub text,
  has_account boolean NOT NULL DEFAULT false,
  notes text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}',
  -- Blocked customers can't place website orders (fake orders, repeated refusals).
  is_blocked boolean NOT NULL DEFAULT false,
  blocked_reason text,
  marketing_opt_in boolean NOT NULL DEFAULT false,
  metadata jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX customers_phone ON customers (phone) WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX customers_email ON customers (lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX customers_google ON customers (google_sub) WHERE google_sub IS NOT NULL;
CREATE INDEX customers_name ON customers (lower(name));

CREATE TABLE customer_addresses (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  label text,
  name text NOT NULL DEFAULT '',
  phone text,
  address text NOT NULL,
  area text,
  district text NOT NULL,
  postal_code text,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customer_addresses_customer ON customer_addresses (customer_id);

CREATE TABLE customer_sessions (
  id text PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX customer_sessions_customer ON customer_sessions (customer_id);

-- Phone sign-in codes; only a hash of the code is kept.
CREATE TABLE otp_codes (
  phone text PRIMARY KEY,
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  last_sent_at timestamptz NOT NULL DEFAULT now()
);
