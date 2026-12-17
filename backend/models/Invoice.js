import { query } from "../lib/db.js";

export async function findInvoice(id, storeId) {
  const invoice = (await query("SELECT * FROM invoices WHERE id = $1 AND store_id = $2", [id, storeId])).rows[0];
  if (!invoice) return null;
  const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [id])).rows;
  return { ...invoice, items };
}
