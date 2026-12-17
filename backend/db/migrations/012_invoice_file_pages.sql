ALTER TABLE invoice_files
  ADD COLUMN IF NOT EXISTS page_number INTEGER,
  ADD COLUMN IF NOT EXISTS file_url TEXT,
  ADD COLUMN IF NOT EXISTS uploaded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS created_by INTEGER REFERENCES users(id);

UPDATE invoice_files
SET uploaded_at = COALESCE(uploaded_at, created_at, NOW())
WHERE uploaded_at IS NULL;

WITH numbered AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY invoice_id ORDER BY id) AS page_number
  FROM invoice_files
  WHERE page_number IS NULL
)
UPDATE invoice_files AS files
SET page_number = numbered.page_number
FROM numbered
WHERE files.id = numbered.id;

CREATE INDEX IF NOT EXISTS idx_invoice_files_invoice_id ON invoice_files (invoice_id);
CREATE INDEX IF NOT EXISTS idx_invoice_files_invoice_page ON invoice_files (invoice_id, page_number);
