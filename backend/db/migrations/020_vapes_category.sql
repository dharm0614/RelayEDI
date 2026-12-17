-- Vapes as a first-class matching category.
-- Nicotine is stored as mg/ml (5% nicotine salt = 50 mg/ml). Device type is
-- disposable | pod | e_liquid | device.

ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS nicotine_strength_mg NUMERIC(8, 2);
ALTER TABLE upc_database ADD COLUMN IF NOT EXISTS device_type TEXT;

CREATE INDEX IF NOT EXISTS idx_upc_database_device_type
  ON upc_database (device_type)
  WHERE device_type IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_upc_database_category_lower
  ON upc_database (lower(category));

COMMENT ON COLUMN upc_database.nicotine_strength_mg IS
  'Nicotine strength in mg/ml. 5% nicotine salt is stored as 50.';
COMMENT ON COLUMN upc_database.device_type IS
  'Vape form factor: disposable, pod, e_liquid, or device.';
