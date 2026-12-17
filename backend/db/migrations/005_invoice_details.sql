ALTER TABLE invoices ADD COLUMN IF NOT EXISTS supplier_name VARCHAR(255);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS supplier_address TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS supplier_phone VARCHAR(50);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS supplier_tax_id VARCHAR(80);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS po_number VARCHAR(100);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS subtotal NUMERIC(12, 2);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(12, 2);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_terms VARCHAR(100);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS notes TEXT;

UPDATE invoices SET supplier_name = supplier WHERE supplier_name IS NULL AND supplier IS NOT NULL;

ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS sku VARCHAR(80);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS unit_of_measure VARCHAR(20);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS extended_price NUMERIC(12, 2);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS tax_amount NUMERIC(10, 2);

UPDATE invoice_items SET extended_price = total_price WHERE extended_price IS NULL;
