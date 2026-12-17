/**
 * Assign remaining forensic GTINs that the live matcher still misses
 * (Go-UPC marketing descriptions list extra fruits). Unmatched rows only.
 */
import dotenv from "dotenv";
dotenv.config();
import { pool, query } from "../lib/db.js";
import { applyUpcToUnmatchedItem } from "../services/gapFillerService.js";

const INVOICE_ID = Number(process.env.INVOICE_ID || 23);
const ASSIGNS = [
  { id: 729, upc: "896650001524", note: "Published Aloevine pineapple 16.9oz / 500ml." },
  { id: 771, upc: "7501073839328", note: "Published Peñafiel Manzanita 600ml." },
  { id: 774, upc: "7501073841925", note: "Published Peñafiel Piñada 600ml." },
  { id: 775, upc: "7501073831933", note: "Published Peñafiel Sangria 600ml." },
];

const applied = [];
for (const row of ASSIGNS) {
  const item = (await query(`SELECT * FROM invoice_items WHERE id = $1 AND invoice_id = $2`, [row.id, INVOICE_ID])).rows[0];
  if (!item) continue;
  const product = (await query(`SELECT * FROM upc_database WHERE upc = $1 LIMIT 1`, [row.upc])).rows[0];
  if (!product) {
    console.log("missing catalog", row.upc);
    continue;
  }
  const ok = await applyUpcToUnmatchedItem(item, {
    upc: row.upc,
    method: "forensic_fill",
    note: row.note,
    product,
  });
  applied.push({ id: row.id, name: item.item_name, upc: row.upc, ok });
}
const totals = (
  await query(
    `SELECT COUNT(*)::int AS total,
            SUM(CASE WHEN matched_upc IS NULL OR btrim(matched_upc)='' THEN 1 ELSE 0 END)::int AS unmatched
     FROM invoice_items WHERE invoice_id = $1`,
    [INVOICE_ID]
  )
).rows[0];
const still = (
  await query(
    `SELECT id, item_name, product_size FROM invoice_items
     WHERE invoice_id = $1 AND (matched_upc IS NULL OR btrim(matched_upc)='')
     ORDER BY id`,
    [INVOICE_ID]
  )
).rows;
console.log(JSON.stringify({ applied, totals, still }, null, 2));
await pool.end();
