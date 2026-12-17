-- Resumable Mexican retail GTIN harvest: review queue + HTTP cache.
-- Live catalog rows stay in upc_database. Below-threshold hits go here.

CREATE TABLE IF NOT EXISTS mexican_gtin_review (
  id SERIAL PRIMARY KEY,
  upc VARCHAR(32) NOT NULL,
  item_name TEXT NOT NULL,
  brand TEXT,
  size VARCHAR(80),
  source TEXT NOT NULL,
  query_name TEXT,
  confidence NUMERIC(4,3) NOT NULL DEFAULT 0,
  reject_reason TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (upc, source, query_name)
);

CREATE INDEX IF NOT EXISTS idx_mexican_gtin_review_status
  ON mexican_gtin_review (status, confidence DESC);

CREATE TABLE IF NOT EXISTS harvest_http_cache (
  cache_key TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  status INTEGER,
  body TEXT,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_harvest_http_cache_fetched
  ON harvest_http_cache (fetched_at);
