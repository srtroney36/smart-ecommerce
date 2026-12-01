-- Foundation: settings, the team (staff, roles, sessions), the audit log and the media library.
--
-- Ids are text with a short prefix (prod_..., ord_...), made by the server (src/lib/ids.ts), sortable by time.
-- Money is numeric(14,2), stored as-is (800 = ৳800), never in cents.

-- ONE settings store for the whole shop. Each key is a section (store, delivery, payments, couriers, notifications,
-- tracking, auth, ai, channels, ...) holding a JSON document validated by its zod schema (src/modules/settings).
-- Secrets (API keys, tokens) never live here: they are environment variables, and a section only says whether
-- they are configured.
CREATE TABLE settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL DEFAULT '{}',
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Roles hold permission keys ("orders:write", "inbox:*", "*"); the catalogue of keys is code (src/auth/permissions.ts).
CREATE TABLE roles (
  id text PRIMARY KEY,
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  description text,
  is_system boolean NOT NULL DEFAULT false,
  permissions jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE staff_users (
  id text PRIMARY KEY,
  email text NOT NULL,
  name text NOT NULL DEFAULT '',
  password_hash text NOT NULL,
  -- The owner always has every permission and cannot be removed or locked out by another member.
  is_owner boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  failed_logins integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX staff_users_email ON staff_users (lower(email));

CREATE TABLE staff_roles (
  user_id text NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  role_id text NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_id)
);

-- A session is a random token in an httpOnly cookie; only its sha256 is stored.
CREATE TABLE staff_sessions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX staff_sessions_user ON staff_sessions (user_id);

-- Who did what. Entity-level history (an order's timeline) lives with the entity; this is the cross-cutting trail
-- (settings changed, a role edited, a refund, a deletion).
CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  actor_id text,
  actor_name text,
  action text NOT NULL,
  entity text,
  entity_id text,
  data jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_at ON audit_log (at DESC);
CREATE INDEX audit_log_entity ON audit_log (entity, entity_id);

-- Every uploaded file: product photos, banners, blog images, review photos, chat attachments.
CREATE TABLE media (
  id text PRIMARY KEY,
  url text NOT NULL,
  storage_key text NOT NULL UNIQUE,
  mime text NOT NULL,
  size_bytes integer NOT NULL DEFAULT 0,
  alt text,
  folder text NOT NULL DEFAULT 'general',
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX media_folder ON media (folder, created_at DESC);

-- Storefront errors reported by the browser / Next.js, for the Error log in Settings.
CREATE TABLE client_errors (
  id bigserial PRIMARY KEY,
  message text NOT NULL,
  digest text,
  path text,
  stack text,
  seen boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
