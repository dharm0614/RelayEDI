/**
 * Dump invoice 23 (2000001) lines, files, and catalog neighbors. Read-only.
 */
import dotenv from "dotenv";
dotenv.config();
import { pool, query } from "../lib/db.js";

const INVOICE_ID = Number(process.env.INVOICE_ID || 23);

const invoice = (await query(`SELECT * FROM invoices WHERE id = $1`, [INVOICE_ID])).rows[0];
const files = (
  await query(
    `SELECT id, filename, mime_type, page_number, octet_length(bytes) AS bytes
     FROM invoice_files WHERE invoice_id = $1 ORDER BY page_number NULLS LAST, id`,
    [INVOICE_ID]
  )
).rows;
const items = (
  await query(
    `SELECT id, item_name, product_size, quantity, unit_price, matched_upc, match_method, match_score, match_note, brand, category
     FROM invoice_items WHERE invoice_id = $1 ORDER BY id`,
    [INVOICE_ID]
  )
).rows;

console.log(
  JSON.stringify(
    {
      invoice: invoice
        ? {
            id: invoice.id,
            invoice_number: invoice.invoice_number,
            store_id: invoice.store_id,
            org_id: invoice.org_id,
            vendor: invoice.vendor_name || invoice.supplier_name || invoice.vendor,
            status: invoice.status,
          }
        : null,
      files,
      totals: {
        total: items.length,
        unmatched: items.filter((row) => !row.matched_upc || !String(row.matched_upc).trim()).length,
        matched: items.filter((row) => row.matched_upc && String(row.matched_upc).trim()).length,
      },
      items,
    },
    null,
    2
  )
);
await pool.end();
