-- Go-UPC catalog + crowdsourced name aliases.

ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS image_url TEXT;
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS weight INTEGER NOT NULL DEFAULT 1;
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS last_fetched_at TIMESTAMPTZ;
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS name_normalized TEXT;

UPDATE upc_database
SET name_normalized = lower(regexp_replace(item_name, '[^a-z0-9]+', ' ', 'g'))
WHERE name_normalized IS NULL;

CREATE INDEX IF NOT EXISTS idx_upc_database_name_normalized ON upc_database (name_normalized);
CREATE INDEX IF NOT EXISTS idx_upc_database_source ON upc_database (source);
CREATE INDEX IF NOT EXISTS idx_upc_database_weight ON upc_database (weight DESC);

CREATE TABLE IF NOT EXISTS upc_name_aliases (
  id SERIAL PRIMARY KEY,
  name_normalized TEXT NOT NULL,
  upc VARCHAR(32) NOT NULL,
  source TEXT NOT NULL DEFAULT 'user_correction',
  hits INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (name_normalized, upc)
);

CREATE INDEX IF NOT EXISTS idx_upc_aliases_name ON upc_name_aliases (name_normalized);

CREATE TABLE IF NOT EXISTS go_upc_calls (
  id SERIAL PRIMARY KEY,
  code TEXT,
  query_name TEXT,
  cached BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL,
  cost_cents INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_go_upc_calls_created ON go_upc_calls (created_at DESC);

-- Crowdsourced corrections can land from tests or system jobs without a user.
ALTER TABLE upc_submissions ALTER COLUMN user_id DROP NOT NULL;

-- Seed GTINs outrank generated catalog rows that share a flavor/pack name.
UPDATE upc_database SET weight = 50 WHERE source = 'seed' AND weight < 50;
UPDATE upc_database SET weight = 100 WHERE source = 'user_correction' AND weight < 100;
