/**
 * Upsert Mexican SKUs confirmed by Open Food Facts and/or Go-UPC.
 * Does not insert guessed GTINs.
 */
import dotenv from "dotenv";
dotenv.config();

import { pool, query } from "../lib/db.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { isValidGtin, normalizeGtin } from "../lib/gtin.js";
import { ITEM_NAME_UPSERT_SQL } from "../lib/catalogName.js";
import { invalidateProductCache } from "../services/upcMatcher.js";
import { UPC_CACHE_KEY } from "../lib/config.js";
import { cacheDel } from "../services/cacheService.js";

const ROWS = [
  ["016229902933", "Foco Roasted Coconut Juice 520ml", "Foco", "520ml", "Beverages", "go_upc"],
  ["887725002416", "Electrolit Electrolyte Drink, Cherry Ice", "Electrolit", null, "Beverages", "go_upc"],
  ["090478008332", "Jarritos Mineragua", "Jarritos", "12.5oz", "Beverages", "open_food_facts"],
  ["090478410029", "Jarritos Tamarind Soda 370ml", "Jarritos", "370ml", "Beverages", "open_food_facts"],
  ["7501013100990", "Jumex Coconut Pineapple Nectar 500ml", "Jumex", "500ml", "Beverages", "open_food_facts"],
];

async function main() {
  let upserted = 0;
  for (const [upc, item_name, brand, size, category, source] of ROWS) {
    const clean = normalizeGtin(upc);
    if (!isValidGtin(clean) && !isValidGtin(upc)) {
      console.warn("skip invalid", upc);
      continue;
    }
    await query(
      `INSERT INTO upc_database (upc, item_name, brand, pack_size, size, category, source, weight, name_normalized)
       VALUES ($1,$2,$3,$4,$5,$6,$7, 20, $8)
       ON CONFLICT (upc) DO UPDATE SET
         item_name = ${ITEM_NAME_UPSERT_SQL},
         brand = COALESCE(NULLIF(upc_database.brand, ''), EXCLUDED.brand),
         size = COALESCE(upc_database.size, EXCLUDED.size),
         pack_size = COALESCE(upc_database.pack_size, EXCLUDED.pack_size),
         weight = GREATEST(upc_database.weight, EXCLUDED.weight)`,
      [clean, item_name, brand, size, size, category, source, normalizeName(item_name)]
    );
    upserted += 1;
  }
  await cacheDel(UPC_CACHE_KEY);
  invalidateProductCache();
  console.log(JSON.stringify({ upserted }));
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
