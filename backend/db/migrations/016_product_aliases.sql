-- Search aliases written at ingest so garbled brand/flavor/size rows stay findable.
-- Catalog barcodes live in upc_database.upc (not a gtin column).

CREATE TABLE IF NOT EXISTS product_aliases (
  id SERIAL PRIMARY KEY,
  upc VARCHAR(32) NOT NULL REFERENCES upc_database(upc) ON DELETE CASCADE,
  alias_type TEXT NOT NULL
    CHECK (alias_type IN ('brand', 'flavor', 'spelling', 'name', 'code', 'size', 'region')),
  alias_value TEXT NOT NULL,
  alias_value_normalized TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (upc, alias_type, alias_value_normalized)
);

CREATE INDEX IF NOT EXISTS idx_product_aliases_lookup
  ON product_aliases (alias_type, alias_value_normalized);
CREATE INDEX IF NOT EXISTS idx_product_aliases_upc ON product_aliases (upc);

CREATE TABLE IF NOT EXISTS user_contributions (
  id SERIAL PRIMARY KEY,
  upc VARCHAR(32) NOT NULL,
  product_name TEXT NOT NULL,
  size TEXT,
  flavor TEXT,
  price NUMERIC(12, 4),
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
  invoice_item_id INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_contributions_store_upc_name
  ON user_contributions (store_id, upc, lower(product_name))
  WHERE store_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_user_contributions_upc ON user_contributions (upc);

CREATE TABLE IF NOT EXISTS catalog_imports (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL,
  source TEXT NOT NULL,
  filename TEXT,
  rows_read INTEGER NOT NULL DEFAULT 0,
  rows_imported INTEGER NOT NULL DEFAULT 0,
  newly_matched INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS catalog_jobs (
  name TEXT PRIMARY KEY,
  last_run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  result JSONB NOT NULL DEFAULT '{}'::jsonb
);
