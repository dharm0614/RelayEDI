ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS match_note TEXT;
