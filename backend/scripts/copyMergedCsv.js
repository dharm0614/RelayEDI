/**
 * Load merged_upcs.csv into upc_database using batched inserts (no psql required).
 */
import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import readline from "readline";
import { pool, query } from "../lib/db.js";
import { UPC_CACHE_KEY } from "../lib/config.js";
import { cacheDel } from "../services/cacheService.js";
import { invalidateProductCache } from "../services/upcMatcher.js";
import { ITEM_NAME_UPSERT_SQL, NAME_NORMALIZED_UPSERT_SQL } from "../lib/catalogName.js";

const MERGED = process.env.UPC_MERGE_CSV || "/tmp/upc-dumps/merged_upcs.csv";
const BATCH = 120;

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else quoted = false;
      } else cur += ch;
    } else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else if (ch === '"') quoted = true;
    else cur += ch;
  }
  out.push(cur);
  return out;
}

async function flush(batch) {
  if (!batch.length) return 0;
  const values = [];
  const params = [];
  batch.forEach((row, index) => {
    const o = index * 10;
    values.push(
      `($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},$${o + 6},$${o + 7},$${o + 8},$${o + 9},$${o + 10})`
    );
    params.push(
      row[0],
      row[1],
      row[2] || null,
      row[3] || null,
      row[4] || null,
      row[5] || null,
      row[6] || "Grocery",
      row[7] || "open_food_facts",
      Number(row[8] || 8),
      row[9] || null
    );
  });
  await query(
    `INSERT INTO upc_database (upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized)
     VALUES ${values.join(",")}
     ON CONFLICT (upc) DO UPDATE SET
       item_name = ${ITEM_NAME_UPSERT_SQL},
       brand = COALESCE(NULLIF(upc_database.brand, ''), EXCLUDED.brand),
       description = COALESCE(upc_database.description, EXCLUDED.description),
       pack_size = COALESCE(upc_database.pack_size, EXCLUDED.pack_size),
       size = COALESCE(upc_database.size, EXCLUDED.size),
       category = CASE WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.category ELSE EXCLUDED.category END,
       weight = GREATEST(upc_database.weight, EXCLUDED.weight),
       name_normalized = ${NAME_NORMALIZED_UPSERT_SQL},
       source = CASE WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.source ELSE EXCLUDED.source END`,
    params
  );
  return batch.length;
}

export async function copyMergedCsv(file = MERGED) {
  if (!fs.existsSync(file)) throw new Error(`Missing ${file}`);
  await query("CREATE INDEX IF NOT EXISTS idx_upc_database_brand_lower ON upc_database (lower(brand))");
  await query("CREATE INDEX IF NOT EXISTS idx_upc_database_item_lower ON upc_database (lower(item_name))");
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  let header = true;
  let batch = [];
  let loaded = 0;
  for await (const line of rl) {
    if (header) {
      header = false;
      continue;
    }
    if (!line.trim()) continue;
    const row = parseCsvLine(line);
    if (!row[0] || !row[1]) continue;
    batch.push(row);
    if (batch.length >= BATCH) {
      loaded += await flush(batch);
      batch = [];
      if (loaded % 150000 === 0) process.stdout.write(`  upserted ${loaded}\n`);
    }
  }
  loaded += await flush(batch);
  await cacheDel(UPC_CACHE_KEY);
  invalidateProductCache();
  const total = (await query("SELECT COUNT(*)::int AS n FROM upc_database")).rows[0].n;
  return { loaded, total };
}

if (process.argv[1] && process.argv[1].endsWith("copyMergedCsv.js")) {
  copyMergedCsv()
    .then(async (result) => {
      console.log(JSON.stringify(result));
      await pool.end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
