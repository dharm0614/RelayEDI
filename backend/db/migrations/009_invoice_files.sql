CREATE TABLE IF NOT EXISTS invoice_files (
  id SERIAL PRIMARY KEY,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  mime_type TEXT,
  bytes BYTEA NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_invoice_files_invoice ON invoice_files (invoice_id);
