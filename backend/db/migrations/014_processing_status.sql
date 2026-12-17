ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS processing_status TEXT NOT NULL DEFAULT 'ready';
ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS processing_error TEXT;
