-- Catalog validation: structured size/flavor, failure log, health snapshots.
-- Catalog barcodes stay in upc_database.upc.

ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS flavor TEXT;
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS original_flavor TEXT;
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS size_value NUMERIC(12, 4);
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS size_unit TEXT;
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS validation_status TEXT;
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS validated_at TIMESTAMPTZ;
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS validation_notes TEXT;

CREATE INDEX IF NOT EXISTS idx_upc_database_validation_status
  ON upc_database (validation_status);
CREATE INDEX IF NOT EXISTS idx_upc_database_flavor
  ON upc_database (lower(flavor));
CREATE INDEX IF NOT EXISTS idx_upc_database_size_unit
  ON upc_database (size_unit);

-- Global original → canonical flavor map (plus per-UPC rows in product_aliases).
CREATE TABLE IF NOT EXISTS flavor_aliases (
  id SERIAL PRIMARY KEY,
  original_text TEXT NOT NULL,
  original_normalized TEXT NOT NULL,
  canonical TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'system',
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'review', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (original_normalized)
);

CREATE INDEX IF NOT EXISTS idx_flavor_aliases_canonical ON flavor_aliases (canonical);

CREATE TABLE IF NOT EXISTS validation_failures (
  id SERIAL PRIMARY KEY,
  upc VARCHAR(32),
  item_name TEXT,
  source TEXT,
  failure_type TEXT NOT NULL,
  field_name TEXT,
  raw_value TEXT,
  message TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'error'
    CHECK (severity IN ('error', 'warning', 'info')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_at TIMESTAMPTZ,
  resolution TEXT
);

CREATE INDEX IF NOT EXISTS idx_validation_failures_open
  ON validation_failures (failure_type, created_at DESC)
  WHERE reviewed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_validation_failures_upc ON validation_failures (upc);

CREATE TABLE IF NOT EXISTS catalog_health_snapshots (
  id SERIAL PRIMARY KEY,
  period TEXT NOT NULL,
  scanned INTEGER NOT NULL DEFAULT 0,
  issues_found INTEGER NOT NULL DEFAULT 0,
  data_quality_score NUMERIC(6, 3),
  report JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_catalog_health_period ON catalog_health_snapshots (period, created_at DESC);

ALTER TABLE catalog_imports ADD COLUMN IF NOT EXISTS rows_rejected INTEGER NOT NULL DEFAULT 0;
ALTER TABLE catalog_imports ADD COLUMN IF NOT EXISTS rows_warnings INTEGER NOT NULL DEFAULT 0;

-- GS1 check digit (same rules as backend/lib/gtin.js).
CREATE OR REPLACE FUNCTION gtin_check_digit_ok(code TEXT) RETURNS BOOLEAN AS $$
DECLARE
  digits TEXT;
  body TEXT;
  full_len INT;
  i INT;
  n INT;
  pos INT;
  checksum INT := 0;
  expected TEXT;
BEGIN
  digits := regexp_replace(COALESCE(code, ''), '[^0-9]', '', 'g');
  IF length(digits) NOT IN (8, 12, 13, 14) THEN
    RETURN FALSE;
  END IF;
  body := left(digits, length(digits) - 1);
  full_len := length(digits);
  FOR i IN 1..length(body) LOOP
    n := substr(body, i, 1)::INT;
    pos := i;
    IF full_len IN (8, 12) THEN
      checksum := checksum + n * (CASE WHEN pos % 2 = 1 THEN 3 ELSE 1 END);
    ELSE
      checksum := checksum + n * (CASE WHEN pos % 2 = 0 THEN 3 ELSE 1 END);
    END IF;
  END LOOP;
  expected := ((10 - (checksum % 10)) % 10)::TEXT;
  RETURN right(digits, 1) = expected;
END;
$$ LANGUAGE plpgsql IMMUTABLE STRICT;

CREATE INDEX IF NOT EXISTS idx_upc_database_gtin_invalid
  ON upc_database (upc)
  WHERE NOT gtin_check_digit_ok(upc);
