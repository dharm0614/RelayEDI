/**
 * Assign remaining published GTINs found during forensic lookup.
 * Unmatched invoice 23 rows only. Does not invent codes.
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
    upc: "856905003109",
    item_name: "Manzela Japanese Style Peanuts 148g",
    brand: "Manzela",
    size: "148g",
    pack_size: "148g",
    category: "Snacks",
    aliases: ["MANZELAZO CACAHUATE JAPONES 10/148 GR"],
    assignIds: [785],
  },
  {
    upc: "7622201692780",
    item_name: "Bubbaloo Azul Mora 47ct",
    brand: "Bubbaloo",
    size: "239.7g",
    pack_size: "47ct",
    category: "Grocery",
    aliases: ["ADAMS BUBBALOO MORA AZUL 47 PZ"],
    assignIds: [787],
  },
  {
    upc: "7622201692803",
    item_name: "Bubbaloo Gum Platano 47ct",
    brand: "Bubbaloo",
    size: "239.7g",
    pack_size: "47ct",
    category: "Grocery",
    aliases: ["ADAMS BUBBALOO PLATANO 47 PZ"],
    assignIds: [788],
  },
  {
    upc: "7622201692841",
    item_name: "Bubbaloo Piña Chamoy 47ct",
    brand: "Bubbaloo",
    size: "239.7g",
    pack_size: "47ct",
    category: "Grocery",
    aliases: ["ADAMS BUBBALOO PIK-PINA 47pz"],
    assignIds: [789],
  },
];

for (const row of PRODUCTS) {
  const product = await upsertCatalogProduct({
    upc: row.upc,
    item_name: row.item_name,
    brand: row.brand,
    size: row.size,
    pack_size: row.pack_size,
    category: row.category,
    source: "go_upc",
    weight: 24,
    name_normalized: normalizeName(row.item_name),
  });
  for (const alias of row.aliases) {
    await rememberNameAlias(alias, row.upc, "web_search");
  }
  for (const id of row.assignIds) {
    const item = (await query(`SELECT * FROM invoice_items WHERE id = $1 AND invoice_id = $2`, [id, INVOICE_ID])).rows[0];
    if (!item) {
      console.log(JSON.stringify({ id, skipped: "missing_item" }));
      continue;
    }
    const ok = await applyUpcToUnmatchedItem(item, {
      upc: row.upc,
      method: "forensic_fill",
      note: "Published GTIN with matching brand, flavor, and pack.",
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
    `SELECT id, item_name, product_size
     FROM invoice_items
     WHERE invoice_id = $1 AND (matched_upc IS NULL OR btrim(matched_upc)='')
     ORDER BY id`,
    [INVOICE_ID]
  )
).rows;
console.log(
  JSON.stringify(
    {
      total: totals.total,
      unmatched: totals.unmatched,
      matched: totals.total - totals.unmatched,
      match_rate: Number((((totals.total - totals.unmatched) / totals.total) * 100).toFixed(1)),
      still,
    },
    null,
    2
  )
);
await pool.end();
