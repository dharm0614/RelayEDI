/**
 * Apply forensic catalog fills for invoice 2000001 unmatched lines.
 * Only stores published GTINs with verified pack size. Does not invent codes.
 * Rematches unmatched invoice_items only.
 *
 * Usage (production): INVOICE_ID=23 node scripts/applyForensic2000001.js
 */
import dotenv from "dotenv";
dotenv.config();

import { pool, query } from "../lib/db.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { invalidateProductCache, matchInvoiceItems } from "../services/upcMatcher.js";
import { upsertCatalogProduct, rememberNameAlias } from "../services/goUpcService.js";
import { applyUpcToUnmatchedItem } from "../services/gapFillerService.js";

const INVOICE_ID = Number(process.env.INVOICE_ID || 23);

const PRODUCTS = [
  {
    upc: "7501013100990",
    item_name: "Jumex Lata Piña Coco 500ml",
    brand: "Jumex",
    size: "500ml",
    pack_size: "500ml",
    aliases: ["JUMEX LATA COCO Y PINA 12 x 16.9 OZ", "JUMEX LATA COCO Y PINA 12x16.9oz"],
  },
  {
    upc: "896650001487",
    item_name: "Aloevine Aloe Vera Drink, Refreshing, Mango 16.9oz",
    brand: "Aloevine",
    size: "16.9oz",
    pack_size: "16.9oz",
    aliases: ["ALOEVINE SABOR MANGO 20X500", "ALOEVINE SABOR MANGO 20X500ML"],
  },
  {
    upc: "896650001524",
    item_name: "Aloevine Aloe Vera Drink, Refreshing, Pineapple 16.9oz",
    brand: "Aloevine",
    size: "16.9oz",
    pack_size: "16.9oz",
    aliases: ["ALOEVINE SABOR PINA 20X500 ML", "ALOEVINE SABOR PINA 20X500ML"],
  },
  {
    upc: "896650001722",
    item_name: "Aloevine Aloe Vera Drink, Refreshing, Pomegranate Granada 16.9oz",
    brand: "Aloevine",
    size: "16.9oz",
    pack_size: "16.9oz",
    aliases: ["ALOEVINE SABOR GRANADA 20X500ML"],
  },
  {
    upc: "7501073842670",
    item_name: "Peñafiel Mangada 600ml",
    brand: "Peñafiel",
    size: "600ml",
    pack_size: "600ml",
    aliases: ["PENAFIEL MANGADA 24/600ml"],
  },
  {
    upc: "7501073839854",
    item_name: "Peñafiel Naranja Naranjada 600ml",
    brand: "Peñafiel",
    size: "600ml",
    pack_size: "600ml",
    aliases: ["PENAFIEL NARANJA 24x600 ml"],
  },
  {
    upc: "750894610259",
    item_name: "Zambos Picositos Spicy Chili Lime Plantain Chips 5.46oz",
    brand: "Zambos",
    size: "5.46oz",
    pack_size: "155g",
    aliases: ["610259 ZAMBOS PICOSITOS 24x5.46oz (155GR) CHICO"],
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
}

invalidateProductCache();
const unmatched = (
  await query(
    `SELECT id, item_name, product_size, matched_upc
     FROM invoice_items
     WHERE invoice_id = $1 AND (matched_upc IS NULL OR btrim(matched_upc) = '')
     ORDER BY id`,
    [INVOICE_ID]
  )
).rows;

const applied = [];
const still = [];
for (const item of unmatched) {
  const hit = (await matchInvoiceItems([{ item_name: item.item_name, size: item.product_size }], { liveRemote: false }))[0]
    ?.match;
  if (hit?.upc) {
    const ok = await applyUpcToUnmatchedItem(item, {
      upc: hit.upc,
      method: hit.match_method || "forensic_fill",
      note: hit.match_note || "Filled from a published barcode with a matching pack size.",
      product: hit,
    });
    if (ok) applied.push({ id: item.id, name: item.item_name, upc: hit.upc, method: hit.match_method });
    else still.push({ id: item.id, name: item.item_name, reason: "apply_blocked" });
  } else {
    still.push({ id: item.id, name: item.item_name, reason: "no_match" });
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

console.log(
  JSON.stringify(
    {
      stored,
      applied,
      still_unmatched: still,
      total: totals.total,
      unmatched: totals.unmatched,
      matched: totals.total - totals.unmatched,
      match_rate: totals.total ? Number((((totals.total - totals.unmatched) / totals.total) * 100).toFixed(1)) : 0,
    },
    null,
    2
  )
);
await pool.end();
