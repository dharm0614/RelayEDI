-- Per-store POS credentials and sync audit trail.

ALTER TABLE stores ADD COLUMN IF NOT EXISTS connected_pos_system TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS pos_api_key_encrypted TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS pos_config_encrypted TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS pos_sync_enabled BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE stores
SET connected_pos_system = pos_system
WHERE connected_pos_system IS NULL AND pos_system IS NOT NULL;

ALTER TABLE stores DROP CONSTRAINT IF EXISTS stores_connected_pos_system_check;
ALTER TABLE stores ADD CONSTRAINT stores_connected_pos_system_check
  CHECK (connected_pos_system IS NULL OR connected_pos_system IN ('modisoft', 'square', 'toast', 'csv'));

ALTER TABLE stores DROP CONSTRAINT IF EXISTS stores_pos_system_check;
ALTER TABLE stores ADD CONSTRAINT stores_pos_system_check
  CHECK (pos_system IN ('modisoft', 'square', 'toast', 'csv'));

CREATE TABLE IF NOT EXISTS pos_sync_logs (
  id SERIAL PRIMARY KEY,
  store_id INTEGER NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  pos_system TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('success', 'failed')),
  error_message TEXT,
  response JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pos_sync_logs_store ON pos_sync_logs (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pos_sync_logs_invoice ON pos_sync_logs (invoice_id);
