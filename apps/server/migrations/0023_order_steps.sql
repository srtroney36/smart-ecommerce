-- Revert, for any step of any order: before a step changes an order, the order as it stood is kept here (its row,
-- lines, parcels, money, returns, flags and stock holds). Reverting the latest step puts that back and removes the
-- stock movements the step made. Steps are tied to their events and movements by the transaction that made them.
CREATE TABLE order_steps (
  id bigserial PRIMARY KEY,
  order_id text NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  tx_id bigint NOT NULL DEFAULT txid_current(),
  at timestamptz NOT NULL DEFAULT now(),
  before jsonb NOT NULL,
  reverted_at timestamptz,
  reverted_by text
);
CREATE INDEX order_steps_open ON order_steps (order_id, id DESC) WHERE reverted_at IS NULL;

-- Which transaction wrote each event and movement (added without a default first, so existing rows stay empty).
ALTER TABLE order_events ADD COLUMN tx_id bigint;
ALTER TABLE order_events ALTER COLUMN tx_id SET DEFAULT txid_current();
ALTER TABLE order_events ADD COLUMN reverted_at timestamptz;
ALTER TABLE stock_movements ADD COLUMN tx_id bigint;
ALTER TABLE stock_movements ALTER COLUMN tx_id SET DEFAULT txid_current();
CREATE INDEX stock_movements_tx ON stock_movements (tx_id) WHERE tx_id IS NOT NULL;
