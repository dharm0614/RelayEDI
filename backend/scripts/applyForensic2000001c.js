/**
 * Upsert remaining verified GTINs, then assign unmatched invoice 23 rows only.
 * Does not overwrite existing matched_upc. Does not invent codes.
 */
import dotenv from "dotenv";
dotenv.config();
import { pool, query } from "../lib/db.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { upsertCatalogProduct, rememberNameAlias } from "../services/goUpcService.js";
import { applyUpcToUnmatchedItem } from "../services/gapFillerService.js";

const INVOICE_ID = Number(process.env.INVOICE_ID || 23);

const PRODUCTS = [
  {
    upc: "896650001524",
    item_name: "Aloevine Aloe Vera Drink, Refreshing, Pineapple 16.9oz",
    brand: "Aloevine",
    size: "16.9oz",
    pack_size: "16.9oz",
    aliases: ["ALOEVINE SABOR PINA 20X500 ML", "ALOEVINE SABOR PINA 20X500ML"],
    assignIds: [729],
  },
  {
    upc: "7501073839328",
    item_name: "Peñafiel Manzanita 600ml",
    brand: "Peñafiel",
    size: "600ml",
    pack_size: "600ml",
    aliases: ["PENAFIEL MANZANITA 24x600 ml"],
    assignIds: [771],
  },
  {
    upc: "7501073841925",
    item_name: "Peñafiel Piñada 600ml",
    brand: "Peñafiel",
    size: "600ml",
    pack_size: "600ml",
    aliases: ["PENAFIEL PINADA 24/600ml"],
    assignIds: [774],
  },
  {
    upc: "7501073831933",
    item_name: "Peñafiel Sangria 600ml",
    brand: "Peñafiel",
    size: "600ml",
    pack_size: "600ml",
    aliases: ["PENAFIEL SANGRIA 24/600ml"],
    assignIds: [775],
  },
];

const stored = [];
for (const row of PRODUCTS) {
  const product = await upsertCatalogProduct({
    upc: row.upc,
    item_name: row.item_name,
    brand: row.brand,
    size: row.size,
    pack_size: row.pack_size,
    category: "Beverages",
    source: "go_upc",
    weight: 24,
    name_normalized: normalizeName(row.item_name),
  });
  for (const alias of row.aliases) {
    await rememberNameAlias(alias, row.upc, "web_search");
  }
  stored.push({ upc: product.upc, item_name: product.item_name, size: product.size });
  for (const id of row.assignIds) {
    const item = (await query(`SELECT * FROM invoice_items WHERE id = $1 AND invoice_id = $2`, [id, INVOICE_ID])).rows[0];
    if (!item) {
      console.log(JSON.stringify({ id, skipped: "missing_item" }));
      continue;
    }
    const ok = await applyUpcToUnmatchedItem(item, {
      upc: row.upc,
      method: "forensic_fill",
      note: "Published GTIN with matching brand, flavor, and pack size.",
      product,
    });
    console.log(JSON.stringify({ id, name: item.item_name, upc: row.upc, already: item.matched_upc || null, ok }));
  }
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
    `SELECT id, item_name, product_size, match_method, match_note
     FROM invoice_items
     WHERE invoice_id = $1 AND (matched_upc IS NULL OR btrim(matched_upc)='')
     ORDER BY id`,
    [INVOICE_ID]
  )
).rows;
const matched = (
  await query(
    `SELECT id, item_name, product_size, matched_upc, match_method
     FROM invoice_items
     WHERE invoice_id = $1 AND matched_upc IS NOT NULL AND btrim(matched_upc) <> ''
     ORDER BY id`,
    [INVOICE_ID]
  )
).rows;

console.log(
  JSON.stringify(
    {
      stored,
      total: totals.total,
      unmatched: totals.unmatched,
      matched: totals.total - totals.unmatched,
      match_rate: totals.total ? Number((((totals.total - totals.unmatched) / totals.total) * 100).toFixed(1)) : 0,
      still,
      matched_lines: matched.map((row) => ({
        id: row.id,
        name: row.item_name,
        size: row.product_size,
        upc: row.matched_upc,
        method: row.match_method,
      })),
    },
    null,
    2
  )
);
await pool.end();
