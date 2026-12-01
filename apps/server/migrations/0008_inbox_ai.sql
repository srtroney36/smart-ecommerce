-- The unified inbox and the AI sales agent.
--
-- A conversation is one customer on one channel (Messenger, Instagram, WhatsApp, the website chat). It links to
-- the shop's customer record as soon as we know who they are (a phone number given in the chat, an order), so
-- the customer's page shows chats and orders together.
--
-- The AI's working memory of a conversation (funnel stage, interest, what they want, the order details collected
-- so far, its note to staff) lives on the conversation row; every turn updates it.

CREATE TABLE conversations (
  id text PRIMARY KEY,
  channel text NOT NULL CHECK (channel IN ('messenger', 'instagram', 'whatsapp', 'web', 'simulator')),
  -- The channel's own id for the customer: Page-scoped id, Instagram-scoped id, WhatsApp number, web visitor id.
  external_id text NOT NULL,
  customer_id text REFERENCES customers(id) ON DELETE SET NULL,
  name text NOT NULL DEFAULT '',
  username text,
  avatar_url text,
  phone text,

  -- Inbox state.
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  assigned_to text REFERENCES staff_users(id) ON DELETE SET NULL,
  unread_count integer NOT NULL DEFAULT 0,
  last_message_at timestamptz,
  -- The customer's own latest message: the 24-hour reply window of Meta's channels counts from this.
  last_inbound_at timestamptz,
  last_message_preview text NOT NULL DEFAULT '',
  staff_notes text NOT NULL DEFAULT '',
  followup_at timestamptz,

  -- The AI's memory and judgement.
  stage text NOT NULL DEFAULT 'new' CHECK (stage IN ('new', 'browsing', 'interested', 'considering', 'ready_to_order', 'ordered', 'support', 'lost')),
  substage text NOT NULL DEFAULT '',
  interest_score integer NOT NULL DEFAULT 0,
  intent text NOT NULL DEFAULT '',
  summary text NOT NULL DEFAULT '',
  preferences text NOT NULL DEFAULT '',
  objections text NOT NULL DEFAULT '',
  interested_product_id text REFERENCES products(id) ON DELETE SET NULL,
  -- Order details collected in the chat: { name, phone, address, area, district, items: [{ variant_id, quantity }] }.
  collected_order jsonb NOT NULL DEFAULT '{}',
  -- A person should look (needs_human), or must take over now (handoff: the AI is paused for this chat).
  needs_human boolean NOT NULL DEFAULT false,
  handoff_reason text,
  handoff_at timestamptz,
  ai_owner_note text NOT NULL DEFAULT '',
  ai_paused boolean NOT NULL DEFAULT false,
  ai_paused_reason text,

  -- The entry point: an ad, a product page on the website, a story.
  referral jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel, external_id)
);
CREATE INDEX conversations_last ON conversations (last_message_at DESC);
CREATE INDEX conversations_customer ON conversations (customer_id);
CREATE INDEX conversations_attention ON conversations (needs_human) WHERE needs_human;

CREATE TABLE messages (
  id bigserial PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  direction text NOT NULL CHECK (direction IN ('in', 'out')),
  author text NOT NULL CHECK (author IN ('customer', 'ai', 'staff', 'system')),
  staff_id text,
  text text NOT NULL DEFAULT '',
  -- What the customer sent beyond words: [{ type: image|audio|video|file, url }].
  attachments jsonb NOT NULL DEFAULT '[]',
  -- What we showed beyond words: { images, cards, chips } (product cards and tap-to-answer buttons).
  payload jsonb,
  -- The AI turn that wrote it: intent, stage, guard flags, model.
  ai_meta jsonb,
  -- The channel's id for the message (dedupes webhook retries). A reply sent as several bubbles has one id per
  -- bubble: the rest are kept too, so Meta's echo of any of them is recognised as ours.
  external_id text,
  extra_external_ids text[] NOT NULL DEFAULT '{}',
  delivery text NOT NULL DEFAULT 'sent' CHECK (delivery IN ('received', 'sent', 'failed')),
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conversation ON messages (conversation_id, id);
CREATE UNIQUE INDEX messages_external ON messages (conversation_id, external_id) WHERE external_id IS NOT NULL;

-- AI replies waiting for a person (Suggest mode, a hand-off's ready-to-send words, a failed turn to retry).
CREATE TABLE ai_drafts (
  id text PRIMARY KEY,
  conversation_id text NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  -- The newest customer message the draft answers.
  for_message_id bigint,
  status text NOT NULL DEFAULT 'ready' CHECK (status IN ('ready', 'sent', 'discarded', 'superseded', 'failed', 'expired')),
  -- What the AI would send: { messages[], cards[], chips[], images[] }.
  reply jsonb NOT NULL DEFAULT '{}',
  -- Why a person sees it: suggest | handoff | price_check | failed.
  reason text NOT NULL DEFAULT 'suggest',
  error text,
  expires_at timestamptz,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_drafts_waiting ON ai_drafts (created_at) WHERE status IN ('ready', 'failed');
CREATE INDEX ai_drafts_conversation ON ai_drafts (conversation_id);

-- Every model call: what it cost and how it ended (Settings → AI → Usage).
CREATE TABLE ai_runs (
  id bigserial PRIMARY KEY,
  conversation_id text,
  feature text NOT NULL CHECK (feature IN ('reply', 'draft', 'simulator', 'summary')),
  provider text NOT NULL,
  model text NOT NULL,
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  tool_calls integer NOT NULL DEFAULT 0,
  latency_ms integer NOT NULL DEFAULT 0,
  -- answered | handoff | drafted | failed | skipped (with the reason in error)
  outcome text NOT NULL,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_runs_created ON ai_runs (created_at DESC);

ALTER TABLE orders ADD CONSTRAINT orders_conversation_fk FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE SET NULL;
