/**
 * Run the automatic gap-filler on one invoice (unmatched lines only).
 * Usage: INVOICE_ID=23 node scripts/fillInvoiceGaps.js
 */
import dotenv from "dotenv";
dotenv.config();

import { pool, query } from "../lib/db.js";
import { fillGapsForInvoice } from "../services/gapFillerService.js";

const invoiceId = Number(process.env.INVOICE_ID || process.argv[2]);
if (!invoiceId) {
  console.error("Usage: INVOICE_ID=23 node scripts/fillInvoiceGaps.js");
  process.exit(1);
}

const report = await fillGapsForInvoice(invoiceId);
const items = (await query(`SELECT match_method, gap_status, matched_upc FROM invoice_items WHERE invoice_id = $1`, [invoiceId]))
  .rows;
const byMethod = {};
for (const item of items) {
  const key = item.matched_upc ? item.match_method || "matched" : item.gap_status || "unmatched";
  byMethod[key] = (byMethod[key] || 0) + 1;
}
console.log(JSON.stringify({ report, by_method: byMethod }, null, 2));
await pool.end();
