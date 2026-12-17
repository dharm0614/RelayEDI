-- Catalog gaps can be seeded from harvest (in-store scan list) as well as
-- unmatched invoice lines. Needs-scan unions both.

ALTER TABLE catalog_gaps
  ADD COLUMN IF NOT EXISTS source VARCHAR(40) NOT NULL DEFAULT 'unmatched_invoice';

ALTER TABLE catalog_gaps
  ADD COLUMN IF NOT EXISTS store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_catalog_gaps_source_status
  ON catalog_gaps (source, status, store_id);
