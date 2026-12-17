-- Distributor catalog ingest: wholesaler product lists seed the gap-filler
-- above Go-UPC. Same GTIN from two distributors is a regional variant; both
-- rows are kept. Matching still keys off upc_database.upc.

ALTER TABLE regional_suppliers
  ADD COLUMN IF NOT EXISTS source VARCHAR(40) NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS confidence SMALLINT NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS parent_distributor_id INTEGER REFERENCES regional_suppliers(id) ON DELETE SET NULL;

COMMENT ON COLUMN regional_suppliers.source IS
  'manual | distributor_catalog | go_upc | user_scan';
COMMENT ON COLUMN regional_suppliers.confidence IS
  '1-10. Gap-filler prefers distributor_catalog (9) over user_scan (7) over go_upc (5).';

CREATE TABLE IF NOT EXISTS distributor_catalog_items (
  id SERIAL PRIMARY KEY,
  distributor_id INTEGER NOT NULL REFERENCES regional_suppliers(id) ON DELETE CASCADE,
  gtin VARCHAR(32) NOT NULL,
  product_name TEXT NOT NULL,
  pack_size TEXT,
  category TEXT,
  cost NUMERIC(12, 4),
  flavor TEXT,
  source VARCHAR(40) NOT NULL DEFAULT 'distributor_catalog',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (distributor_id, gtin)
);

CREATE INDEX IF NOT EXISTS idx_distributor_catalog_items_gtin
  ON distributor_catalog_items (gtin);
CREATE INDEX IF NOT EXISTS idx_distributor_catalog_items_name
  ON distributor_catalog_items (lower(product_name));

-- Core-Mark RL is a roll of 5 tins/cans (5/TIN, 5/15 CT, 5/20 CT).
-- Do not treat 1 RL as a 50-pack; that figure is not in the vendor data.
DO $$
BEGIN
  INSERT INTO size_conversions (organization_id, from_unit, to_unit, region, conversion_factor, tolerance_percent)
  VALUES (NULL, 'RL', 'tin', 'universal', 5.0, 5.0)
  ON CONFLICT (from_unit, to_unit, region) WHERE organization_id IS NULL
  DO UPDATE SET conversion_factor = EXCLUDED.conversion_factor;
EXCEPTION
  WHEN undefined_table THEN NULL;
END $$;
