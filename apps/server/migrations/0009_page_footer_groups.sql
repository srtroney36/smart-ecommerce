-- Group editable pages into the storefront footer's columns: Information, Support, and Consumer Policy.
ALTER TABLE pages
  ADD COLUMN footer_group text NOT NULL DEFAULT 'information'
  CHECK (footer_group IN ('information', 'support', 'consumer_policy'));
