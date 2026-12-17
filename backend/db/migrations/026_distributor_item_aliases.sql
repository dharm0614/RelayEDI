-- Item-number aliases, catalog-import conflicts, catalog scans, harvest
-- decode review log, and the distributor sales-rep role.
-- Matching keys (distributor, item number) → GTIN for every store.

ALTER TABLE distributor_catalog_items
  ADD COLUMN IF NOT EXISTS item_number VARCHAR(80);

CREATE UNIQUE INDEX IF NOT EXISTS idx_distributor_catalog_items_item_number
  ON distributor_catalog_items (distributor_id, item_number)
  WHERE item_number IS NOT NULL AND btrim(item_number) <> '';

CREATE TABLE IF NOT EXISTS distributor_item_aliases (
  id SERIAL PRIMARY KEY,
  distributor_id INTEGER NOT NULL REFERENCES regional_suppliers(id) ON DELETE CASCADE,
  item_number VARCHAR(80) NOT NULL,
  gtin VARCHAR(32) NOT NULL,
  product_name TEXT,
  pack_size TEXT,
  source VARCHAR(40) NOT NULL DEFAULT 'distributor_catalog',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (distributor_id, item_number)
);

CREATE INDEX IF NOT EXISTS idx_distributor_item_aliases_gtin
  ON distributor_item_aliases (gtin);
CREATE INDEX IF NOT EXISTS idx_distributor_item_aliases_item
  ON distributor_item_aliases (lower(item_number));

CREATE TABLE IF NOT EXISTS distributor_catalog_conflicts (
  id SERIAL PRIMARY KEY,
  distributor_id INTEGER REFERENCES regional_suppliers(id) ON DELETE CASCADE,
  item_number VARCHAR(80),
  incoming_gtin VARCHAR(32),
  existing_gtin VARCHAR(32),
  product_name TEXT,
  existing_name TEXT,
  reason TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'rejected')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_distributor_catalog_conflicts_status
  ON distributor_catalog_conflicts (status, created_at DESC);

CREATE TABLE IF NOT EXISTS catalog_scan_photos (
  id SERIAL PRIMARY KEY,
  organization_id INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
  store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  invoice_item_id INTEGER REFERENCES invoice_items(id) ON DELETE SET NULL,
  gtin VARCHAR(32) NOT NULL,
  brand TEXT,
  product_name TEXT,
  pack_size TEXT,
  photo BYTEA,
  photo_media_type VARCHAR(80) NOT NULL DEFAULT 'image/jpeg',
  source VARCHAR(40) NOT NULL DEFAULT 'user_scan',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_catalog_scan_photos_gtin
  ON catalog_scan_photos (gtin, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_catalog_scan_photos_store
  ON catalog_scan_photos (store_id, created_at DESC);

CREATE TABLE IF NOT EXISTS harvest_decode_log (
  id SERIAL PRIMARY KEY,
  upc VARCHAR(32) NOT NULL,
  item_name TEXT,
  brand TEXT,
  size TEXT,
  query_name TEXT,
  source TEXT NOT NULL DEFAULT 'listing_image',
  confirm_reason TEXT,
  image_url TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_harvest_decode_log_created
  ON harvest_decode_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_harvest_decode_log_upc
  ON harvest_decode_log (upc);

ALTER TABLE organization_members DROP CONSTRAINT IF EXISTS organization_members_role_check;
ALTER TABLE organization_members
  ADD CONSTRAINT organization_members_role_check
  CHECK (role IN ('owner', 'admin', 'user', 'store_manager', 'accountant', 'org_admin', 'rep'));

ALTER TABLE store_members DROP CONSTRAINT IF EXISTS store_members_role_check;
ALTER TABLE store_members
  ADD CONSTRAINT store_members_role_check
  CHECK (role IN ('store_manager', 'accountant', 'rep'));

ALTER TABLE store_invites DROP CONSTRAINT IF EXISTS store_invites_role_check;
ALTER TABLE store_invites
  ADD CONSTRAINT store_invites_role_check
  CHECK (role IN ('admin', 'store_manager', 'accountant', 'user', 'rep'));
