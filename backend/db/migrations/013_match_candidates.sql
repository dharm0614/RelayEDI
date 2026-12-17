ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS match_candidates JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_invoice_items_unmatched
  ON invoice_items (invoice_id)
  WHERE matched_upc IS NULL OR btrim(matched_upc) = '';
