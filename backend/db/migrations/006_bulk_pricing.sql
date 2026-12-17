ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS standard_package_format VARCHAR(100);
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS standard_case_cost NUMERIC(10, 2);
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS per_unit_price NUMERIC(10, 4);
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS units_per_package INTEGER;
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS package_confirmed BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS package_correction_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS package_format_patterns (
  id SERIAL PRIMARY KEY,
  pattern_regex TEXT NOT NULL UNIQUE,
  units_group INTEGER NOT NULL DEFAULT 1,
  cases_group INTEGER,
  units_per_package INTEGER,
  description TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO package_format_patterns (pattern_regex, units_group, cases_group, description) VALUES
  ('(\d+)\s*cases?\s+of\s+(\d+)', 2, 1, '5 cases of 24'),
  ('(\d+)\s*[xX×]\s*(\d+)', 1, 2, '24x5 means 24 units per case, 5 cases'),
  ('(\d+)\s*/\s*(\d+)', 1, 2, '10/48 means 10 count, 48 cases'),
  ('(\d+)\s*(?:units?|ct|count)\s*(?:per\s*(?:case|box))?', 1, NULL, '24 units per case'),
  ('(?:case|box|carton)\s+of\s+(\d+)', 1, NULL, 'case of 24'),
  ('(\d+)\s*(?:pk|pack)', 1, NULL, '12pk')
ON CONFLICT (pattern_regex) DO NOTHING;

CREATE TABLE IF NOT EXISTS upc_corrections (
  id SERIAL PRIMARY KEY,
  product_name TEXT,
  upc VARCHAR(32),
  field_corrected TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  user_id INTEGER REFERENCES users(id),
  store_id INTEGER REFERENCES stores(id),
  invoice_item_id INTEGER REFERENCES invoice_items(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_upc_corrections_upc ON upc_corrections (upc, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_upc_corrections_name ON upc_corrections (lower(product_name));

ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS bulk_format VARCHAR(80);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS units_per_case INTEGER;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS case_quantity NUMERIC(12, 3);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS case_cost NUMERIC(10, 2);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS per_unit_price NUMERIC(10, 4);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS total_units NUMERIC(12, 3);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS pricing_source VARCHAR(40);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS package_mismatch BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS expected_units_per_case INTEGER;
