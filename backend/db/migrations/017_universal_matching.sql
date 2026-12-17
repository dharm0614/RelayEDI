-- Universal product matching: any category, any region.
-- Catalog barcodes stay in upc_database.upc. These tables drive matching rules.

CREATE TABLE IF NOT EXISTS product_categories (
  id SERIAL PRIMARY KEY,
  category_name VARCHAR(80) NOT NULL,
  region VARCHAR(80) NOT NULL,
  key_attributes JSONB NOT NULL DEFAULT '[]'::jsonb,
  required_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
  icon VARCHAR(40) NOT NULL DEFAULT 'package',
  color VARCHAR(16) NOT NULL DEFAULT '#1e3a5f',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (category_name, region)
);

CREATE TABLE IF NOT EXISTS regional_suppliers (
  id SERIAL PRIMARY KEY,
  supplier_name VARCHAR(160) NOT NULL,
  region VARCHAR(80) NOT NULL,
  categories JSONB NOT NULL DEFAULT '[]'::jsonb,
  website VARCHAR(500),
  contact_email VARCHAR(255),
  api_available BOOLEAN NOT NULL DEFAULT FALSE,
  api_endpoint VARCHAR(500),
  csv_columns_expected JSONB NOT NULL DEFAULT '["gtin","product_name","size","flavor","price","pack_format"]'::jsonb,
  last_catalog_update TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (supplier_name, region)
);

CREATE TABLE IF NOT EXISTS alias_rules (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
  category VARCHAR(80) NOT NULL,
  region VARCHAR(80) NOT NULL,
  alias_type VARCHAR(40) NOT NULL
    CHECK (alias_type IN ('flavor', 'brand', 'spelling', 'size', 'code', 'subregion')),
  source_value VARCHAR(160) NOT NULL,
  target_value VARCHAR(160) NOT NULL,
  priority INTEGER NOT NULL DEFAULT 1,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_alias_rules_system
  ON alias_rules (category, region, alias_type, source_value)
  WHERE organization_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_alias_rules_org
  ON alias_rules (organization_id, category, region, alias_type, source_value)
  WHERE organization_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_alias_rules_lookup
  ON alias_rules (category, region, active, priority DESC);

CREATE TABLE IF NOT EXISTS size_conversions (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
  from_unit VARCHAR(24) NOT NULL,
  to_unit VARCHAR(24) NOT NULL,
  region VARCHAR(80) NOT NULL DEFAULT 'universal',
  conversion_factor NUMERIC(18, 8) NOT NULL,
  tolerance_percent NUMERIC(6, 2) NOT NULL DEFAULT 5.0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_size_conversions_system
  ON size_conversions (from_unit, to_unit, region)
  WHERE organization_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_size_conversions_org
  ON size_conversions (organization_id, from_unit, to_unit, region)
  WHERE organization_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS audit_rules (
  id SERIAL PRIMARY KEY,
  category VARCHAR(80) NOT NULL,
  rule_type VARCHAR(40) NOT NULL
    CHECK (rule_type IN ('missing_field', 'duplicate_gtin', 'spelling_variant', 'size_mismatch')),
  field_name VARCHAR(80) NOT NULL,
  condition VARCHAR(20) NOT NULL DEFAULT 'required'
    CHECK (condition IN ('required', 'recommended', 'optional')),
  severity VARCHAR(20) NOT NULL DEFAULT 'warning'
    CHECK (severity IN ('critical', 'warning', 'info')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (category, rule_type, field_name)
);

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS product_category VARCHAR(80);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS matching_region VARCHAR(80);
