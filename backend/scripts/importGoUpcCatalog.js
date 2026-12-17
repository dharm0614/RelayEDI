import dotenv from "dotenv";
dotenv.config();

import { query, pool } from "../lib/db.js";
import { generateConvenienceCatalog, generateStaples, TARGET_CATALOG_SIZE } from "../db/generateConvenienceCatalog.js";
import { UPC_CACHE_KEY } from "../lib/config.js";
import { cacheDel } from "../services/cacheService.js";
import { isGoUpcConfigured, lookupCode } from "../services/goUpcService.js";

const BATCH = 800;

export async function upsertStaples() {
  const staples = generateStaples();
  for (const item of staples) {
    await query(
      `INSERT INTO upc_database (upc, item_name, brand, description, pack_size, category, source, weight, name_normalized)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (upc) DO UPDATE SET
         item_name = EXCLUDED.item_name,
         brand = EXCLUDED.brand,
         description = EXCLUDED.description,
         pack_size = EXCLUDED.pack_size,
         category = EXCLUDED.category,
         weight = GREATEST(upc_database.weight, EXCLUDED.weight),
         name_normalized = EXCLUDED.name_normalized,
         source = CASE WHEN upc_database.source IN ('user_correction','go_upc','seed') THEN upc_database.source ELSE EXCLUDED.source END`,
      [
        item.upc,
        item.item_name,
        item.brand,
        item.description,
        item.pack_size,
        item.category,
        item.source,
        item.weight,
        item.name_normalized,
      ]
    );
  }
  await cacheDel(UPC_CACHE_KEY);
  return staples.length;
}

export async function importConvenienceCatalog({ target = TARGET_CATALOG_SIZE, synthetic = false } = {}) {
  if (!synthetic) {
    const current = (await query("SELECT COUNT(*)::int AS n FROM upc_database")).rows[0].n;
    return { imported: 0, total: current, skipped: true, staples: 0, reason: "synthetic catalog disabled" };
  }
  const staples = await upsertStaples();
  const current = (await query("SELECT COUNT(*)::int AS n FROM upc_database WHERE source <> 'generated'")).rows[0].n;
  if (current >= target) {
    return { imported: 0, total: current, skipped: true, staples };
  }

  await query("DELETE FROM upc_database WHERE source = 'generated'");
  const products = generateConvenienceCatalog(target);
  let imported = 0;
  for (let i = 0; i < products.length; i += BATCH) {
    const slice = products.slice(i, i + BATCH);
    const values = [];
    const params = [];
    slice.forEach((item, index) => {
      const o = index * 9;
      values.push(`($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},$${o + 6},$${o + 7},$${o + 8},$${o + 9})`);
      params.push(
        item.upc,
        item.item_name,
        item.brand,
        item.description,
        item.pack_size,
        item.category,
        item.source,
        item.weight,
        item.name_normalized
      );
    });
    await query(
      `INSERT INTO upc_database (upc, item_name, brand, description, pack_size, category, source, weight, name_normalized)
       VALUES ${values.join(",")}
       ON CONFLICT (upc) DO UPDATE SET
         source = CASE WHEN upc_database.source IN ('user_correction','go_upc','seed') THEN upc_database.source ELSE EXCLUDED.source END,
         weight = GREATEST(upc_database.weight, EXCLUDED.weight),
         name_normalized = COALESCE(upc_database.name_normalized, EXCLUDED.name_normalized)`,
      params
    );
    imported += slice.length;
  }
  await cacheDel(UPC_CACHE_KEY);
  const total = (await query("SELECT COUNT(*)::int AS n FROM upc_database")).rows[0].n;
  return { imported, total, skipped: false, staples };
}

export async function enrichKnownCodes(codes = []) {
  const results = [];
  for (const code of codes) {
    results.push(await lookupCode(code));
  }
  return results;
}

export async function runImport() {
  const synthetic = process.argv.includes("--synthetic");
  const result = await importConvenienceCatalog({ synthetic });
  console.log(
    `Go-UPC catalog ready. imported=${result.imported} total=${result.total} live=${isGoUpcConfigured()} synthetic=${synthetic}`
  );
  return result;
}

if (process.argv[1] && process.argv[1].endsWith("importGoUpcCatalog.js")) {
  runImport()
    .then(async () => pool.end())
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
