/**
 * Load every free bulk UPC dump into upc_database, then rematch invoices.
 * Does not wipe seed or user_correction rows.
 */
import dotenv from "dotenv";
dotenv.config();

import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool, query } from "../lib/db.js";
import { UPC_CACHE_KEY } from "../lib/config.js";
import { cacheDel } from "../services/cacheService.js";
import { invalidateProductCache } from "../services/upcMatcher.js";
import { ethnicStaplesReal } from "../db/ethnicStaplesReal.js";
import { tobaccoStaplesReal } from "../db/tobaccoStaplesReal.js";
import { extractSize } from "../services/sizeExtractorService.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { isValidGtin, normalizeGtin } from "../lib/gtin.js";
import { ITEM_NAME_UPSERT_SQL, NAME_NORMALIZED_UPSERT_SQL } from "../lib/catalogName.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DUMP_DIR = process.env.UPC_DUMP_DIR || "/tmp/upc-dumps";
const MERGED = process.env.UPC_MERGE_CSV || path.join(DUMP_DIR, "merged_upcs.csv");

const DOWNLOADS = [
  ["off-products.csv.gz", "https://static.openfoodfacts.org/data/en.openfoodfacts.org.products.csv.gz"],
  ["usda-branded.zip", "https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_branded_food_csv_2026-04-30.zip"],
  ["opf-products.csv.gz", "https://static.openproductsfacts.org/data/en.openproductsfacts.org.products.csv.gz"],
  ["obf-products.csv.gz", "https://static.openbeautyfacts.org/data/en.openbeautyfacts.org.products.csv.gz"],
];

const OPTIONAL = [
  ["github-upcs.csv", "https://raw.githubusercontent.com/datasets/gtin/master/data/gtin.csv"],
];

function run(command, args, extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: "inherit",
      env: { ...process.env, ...extraEnv },
    });
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} exited ${code}`));
    });
  });
}

async function downloadFile(dest, url) {
  const full = path.join(DUMP_DIR, dest);
  if (fs.existsSync(full) && fs.statSync(full).size > 1000) {
    console.log(`keep ${dest} (${fs.statSync(full).size} bytes)`);
    return;
  }
  console.log(`download ${dest}`);
  await run("curl", ["-L", "--retry", "8", "--retry-delay", "4", "-C", "-", "-o", full, url]);
}

async function downloadAll() {
  fs.mkdirSync(DUMP_DIR, { recursive: true });
  await Promise.all(DOWNLOADS.map(([file, url]) => downloadFile(file, url)));
  await Promise.all(
    OPTIONAL.map(async ([file, url]) => {
      try {
        await downloadFile(file, url);
      } catch (err) {
        console.warn(`optional skip ${file}: ${err.message}`);
      }
    })
  );
}

async function upsertStaples() {
  const rows = [...ethnicStaplesReal(), ...tobaccoStaplesReal()].filter((row) => isValidGtin(normalizeGtin(row.upc)));
  if (!rows.length) return 0;
  const values = [];
  const params = [];
  rows.forEach((item, index) => {
    const o = index * 10;
    values.push(`($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},$${o + 6},$${o + 7},$${o + 8},$${o + 9},$${o + 10})`);
    params.push(
      normalizeGtin(item.upc),
      item.item_name,
      item.brand,
      item.description || null,
      item.pack_size || null,
      item.size || extractSize(item.pack_size) || extractSize(item.item_name) || null,
      item.category,
      item.source || "curated",
      item.weight || 22,
      item.name_normalized || normalizeName(item.item_name)
    );
  });
  await query(
    `INSERT INTO upc_database (upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized)
     VALUES ${values.join(",")}
     ON CONFLICT (upc) DO UPDATE SET
       weight = GREATEST(upc_database.weight, EXCLUDED.weight),
       source = CASE WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.source ELSE upc_database.source END`,
    params
  );
  return rows.length;
}

async function copyMerged() {
  await query(`
    CREATE TABLE IF NOT EXISTS upc_load_staging (
      upc VARCHAR(32) PRIMARY KEY,
      item_name TEXT,
      brand TEXT,
      description TEXT,
      pack_size TEXT,
      size TEXT,
      category TEXT,
      source TEXT,
      weight INTEGER,
      name_normalized TEXT
    )
  `);
  await query("TRUNCATE upc_load_staging");
  const dbUrl = process.env.DATABASE_URL;
  if (!dbUrl) throw new Error("DATABASE_URL is required");
  await run("psql", [dbUrl, "-v", "ON_ERROR_STOP=1", "-c", `\\copy upc_load_staging FROM '${MERGED}' WITH (FORMAT csv, HEADER true)`]);
  const inserted = await query(
    `INSERT INTO upc_database (upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized)
     SELECT upc, item_name, brand, NULLIF(description, ''), NULLIF(pack_size, ''), NULLIF(size, ''), category, source, weight, name_normalized
     FROM upc_load_staging
     ON CONFLICT (upc) DO UPDATE SET
       item_name = ${ITEM_NAME_UPSERT_SQL},
       brand = COALESCE(NULLIF(upc_database.brand, ''), EXCLUDED.brand),
       description = COALESCE(upc_database.description, EXCLUDED.description),
       pack_size = COALESCE(upc_database.pack_size, EXCLUDED.pack_size),
       size = COALESCE(upc_database.size, EXCLUDED.size),
       category = CASE
         WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.category
         ELSE EXCLUDED.category
       END,
       weight = GREATEST(upc_database.weight, EXCLUDED.weight),
       name_normalized = ${NAME_NORMALIZED_UPSERT_SQL},
       source = CASE
         WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.source
         ELSE upc_database.source
       END`
  );
  await query("CREATE INDEX IF NOT EXISTS idx_upc_database_brand_lower ON upc_database (lower(brand))");
  await query("CREATE INDEX IF NOT EXISTS idx_upc_database_item_lower ON upc_database (lower(item_name))");
  return inserted.rowCount;
}

export async function loadAllUpcSources({ skipDownload = false } = {}) {
  const before = (await query("SELECT COUNT(*)::int AS n FROM upc_database")).rows[0].n;
  const beforeSources = (await query("SELECT source, COUNT(*)::int AS n FROM upc_database GROUP BY source ORDER BY n DESC")).rows;
  if (!skipDownload) await downloadAll();
  if (process.env.SKIP_UPC_MERGE !== "1") {
    await run("python3", [path.join(__dirname, "mergeUpcDumps.py")], { UPC_DUMP_DIR: DUMP_DIR, UPC_MERGE_CSV: MERGED });
  }
  if (!fs.existsSync(MERGED)) throw new Error(`Missing merged catalog ${MERGED}`);
  const upserted = await copyMerged();
  const staples = await upsertStaples();
  await cacheDel(UPC_CACHE_KEY);
  invalidateProductCache();
  const after = (await query("SELECT COUNT(*)::int AS n FROM upc_database")).rows[0].n;
  const sources = (await query("SELECT source, COUNT(*)::int AS n FROM upc_database GROUP BY source ORDER BY n DESC")).rows;
  const categories = (await query("SELECT category, COUNT(*)::int AS n FROM upc_database GROUP BY category ORDER BY n DESC")).rows;
  let mergeStats = {};
  try {
    mergeStats = JSON.parse(fs.readFileSync(path.join(DUMP_DIR, "merge_stats.json"), "utf8"));
  } catch {
    mergeStats = {};
  }
  return { before, after, added: after - before, upserted, staples, beforeSources, sources, categories, mergeStats };
}

if (process.argv[1] && process.argv[1].endsWith("loadAllUpcSources.js")) {
  loadAllUpcSources({ skipDownload: process.env.SKIP_UPC_DOWNLOAD === "1" })
    .then(async (result) => {
      console.log(JSON.stringify(result, null, 2));
      await pool.end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
