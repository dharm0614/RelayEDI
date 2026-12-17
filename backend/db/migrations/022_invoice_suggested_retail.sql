ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS suggested_retail_price NUMERIC(10, 2),
  ADD COLUMN IF NOT EXISTS dept_code VARCHAR(3);
