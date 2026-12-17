ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS size VARCHAR(50);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS product_size VARCHAR(50);

CREATE INDEX IF NOT EXISTS idx_upc_database_size ON upc_database (size);
