/**
 * Record supplier catalog requests for remaining unmatched invoice 23 lines.
 */
import dotenv from "dotenv";
dotenv.config();
import { pool, query } from "../lib/db.js";
import { requestCatalogsForUnmatched } from "../services/supplierCatalogRequestService.js";

const INVOICE_ID = Number(process.env.INVOICE_ID || 23);
const still = (
  await query(
    `SELECT item_name, product_size FROM invoice_items
     WHERE invoice_id = $1 AND (matched_upc IS NULL OR btrim(matched_upc)='')
     ORDER BY id`,
    [INVOICE_ID]
  )
).rows;
const requested = await requestCatalogsForUnmatched(still);
console.log(JSON.stringify({ still, requested }, null, 2));
await pool.end();
