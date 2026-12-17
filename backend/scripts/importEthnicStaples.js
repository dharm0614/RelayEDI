import dotenv from "dotenv";
dotenv.config();
import { pool, query } from "../lib/db.js";
import { UPC_CACHE_KEY } from "../lib/config.js";
import { cacheDel } from "../services/cacheService.js";
import { invalidateProductCache } from "../services/upcMatcher.js";
import { ethnicStaplesReal } from "../db/ethnicStaplesReal.js";
import { tobaccoStaplesReal } from "../db/tobaccoStaplesReal.js";

const rows = [...ethnicStaplesReal(), ...tobaccoStaplesReal()];
if (!rows.length) {
  console.log("no staples");
  await pool.end();
  process.exit(0);
}

const values = [];
const params = [];
rows.forEach((item, index) => {
  const o = index * 10;
  values.push(`($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},$${o + 6},$${o + 7},$${o + 8},$${o + 9},$${o + 10})`);
  params.push(
    item.upc,
    item.item_name,
    item.brand,
    item.description,
    item.pack_size,
    item.pack_size,
    item.category,
    item.source,
    item.weight,
    item.name_normalized
  );
});

await query(
  `INSERT INTO upc_database (upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized)
   VALUES ${values.join(",")}
   ON CONFLICT (upc) DO UPDATE SET
     item_name = CASE WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.item_name ELSE EXCLUDED.item_name END,
     brand = COALESCE(EXCLUDED.brand, upc_database.brand),
     pack_size = COALESCE(EXCLUDED.pack_size, upc_database.pack_size),
     size = COALESCE(upc_database.size, EXCLUDED.size),
     category = CASE WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.category ELSE EXCLUDED.category END,
     weight = GREATEST(upc_database.weight, EXCLUDED.weight),
     name_normalized = CASE WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.name_normalized ELSE EXCLUDED.name_normalized END,
     source = CASE WHEN upc_database.source IN ('user_correction','seed','go_upc') THEN upc_database.source ELSE EXCLUDED.source END`,
  params
);
await cacheDel(UPC_CACHE_KEY);
invalidateProductCache();
const total = (await query("SELECT COUNT(*)::int AS n FROM upc_database")).rows[0].n;
console.log(JSON.stringify({ upserted: rows.length, total }, null, 2));
await pool.end();
