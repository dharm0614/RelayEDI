-- Automatic gap-filler: track unmatched product+size lines, web-search hits,
-- invoice-image barcode re-extracts, manufacturer catalog requests, and
-- store-scanned barcode confirmations. Catalog barcodes stay in upc_database.upc.

ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS gap_status VARCHAR(40),
  ADD COLUMN IF NOT EXISTS gap_candidates JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE IF NOT EXISTS catalog_gaps (
  id SERIAL PRIMARY KEY,
  gap_key VARCHAR(240) NOT NULL UNIQUE,
  product_name TEXT NOT NULL,
  size_text VARCHAR(80),
  brand VARCHAR(120),
  frequency INTEGER NOT NULL DEFAULT 0,
  status VARCHAR(40) NOT NULL DEFAULT 'open',
  resolved_upc VARCHAR(32),
  resolved_via VARCHAR(40),
  last_attempt_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_catalog_gaps_status_freq
  ON catalog_gaps (status, frequency DESC);

CREATE TABLE IF NOT EXISTS gap_web_searches (
  id SERIAL PRIMARY KEY,
  gap_id INTEGER REFERENCES catalog_gaps(id) ON DELETE CASCADE,
  query TEXT NOT NULL,
  source VARCHAR(40) NOT NULL,
  raw_excerpt TEXT,
  found_gtins JSONB NOT NULL DEFAULT '[]'::jsonb,
  accepted_upc VARCHAR(32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gap_web_searches_gap ON gap_web_searches (gap_id);

CREATE TABLE IF NOT EXISTS gap_barcode_extracts (
  id SERIAL PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  page_number INTEGER,
  barcodes JSONB NOT NULL DEFAULT '[]'::jsonb,
  source VARCHAR(40) NOT NULL DEFAULT 'claude_vision',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_gap_barcode_extracts_invoice
  ON gap_barcode_extracts (invoice_id);

CREATE TABLE IF NOT EXISTS supplier_catalog_requests (
  id SERIAL PRIMARY KEY,
  brand VARCHAR(120) NOT NULL,
  to_email VARCHAR(255),
  status VARCHAR(40) NOT NULL DEFAULT 'draft',
  examples JSONB NOT NULL DEFAULT '[]'::jsonb,
  last_requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_supplier_catalog_requests_brand
  ON supplier_catalog_requests (lower(brand));

CREATE TABLE IF NOT EXISTS barcode_confirmations (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL,
  store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
  invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  invoice_item_id INTEGER REFERENCES invoice_items(id) ON DELETE SET NULL,
  product_name TEXT NOT NULL,
  product_key VARCHAR(240) NOT NULL,
  size_text VARCHAR(80),
  size_key VARCHAR(80) NOT NULL DEFAULT '',
  upc VARCHAR(32) NOT NULL,
  verified BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_barcode_confirmations_store_key
  ON barcode_confirmations (store_id, product_key, size_key, upc)
  WHERE store_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_barcode_confirmations_product
  ON barcode_confirmations (product_key, size_key, upc);
