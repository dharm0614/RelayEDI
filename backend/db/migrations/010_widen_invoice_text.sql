ALTER TABLE invoices ALTER COLUMN po_number TYPE TEXT;
ALTER TABLE invoices ALTER COLUMN payment_terms TYPE TEXT;
ALTER TABLE invoices ALTER COLUMN supplier_phone TYPE TEXT;
ALTER TABLE invoices ALTER COLUMN supplier_tax_id TYPE TEXT;

ALTER TABLE invoice_items ALTER COLUMN sku TYPE TEXT;
ALTER TABLE invoice_items ALTER COLUMN unit_of_measure TYPE TEXT;
ALTER TABLE invoice_items ALTER COLUMN bulk_format TYPE TEXT;
ALTER TABLE invoice_items ALTER COLUMN product_size TYPE TEXT;

ALTER TABLE upc_database ALTER COLUMN standard_package_format TYPE TEXT;
ALTER TABLE upc_database ALTER COLUMN size TYPE TEXT;
