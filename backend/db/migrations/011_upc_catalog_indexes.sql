-- Indexes used when the UPC catalog is too large to load into Fuse at once.

CREATE INDEX IF NOT EXISTS idx_upc_database_brand_lower ON upc_database (lower(brand));
CREATE INDEX IF NOT EXISTS idx_upc_database_item_lower ON upc_database (lower(item_name));
CREATE INDEX IF NOT EXISTS idx_upc_database_source ON upc_database (source);
