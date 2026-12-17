/**
 * Pull public convenience-store barcodes from Open Food Facts into upc_database.
 * Uses the v2 brand search API plus curated Mexican/c-store staples.
 */
import dotenv from "dotenv";
dotenv.config();

import { pool, query } from "../lib/db.js";
import { UPC_CACHE_KEY } from "../lib/config.js";
import { cacheDel } from "../services/cacheService.js";
import { invalidateProductCache } from "../services/upcMatcher.js";
import { CONVENIENCE_BRAND_FEEDS } from "../db/convenienceBrandFeeds.js";
import { ethnicStaplesReal } from "../db/ethnicStaplesReal.js";
import { tobaccoStaplesReal } from "../db/tobaccoStaplesReal.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { isValidGtin, normalizeGtin } from "../lib/gtin.js";
import { extractSize } from "../services/sizeExtractorService.js";
import { pickOffProductName } from "../lib/catalogName.js";

const HOST = process.env.OFF_HOST || "https://world.openfoodfacts.org";
const PAGE_SIZE = Number(process.env.OFF_PAGE_SIZE || 50);
const DELAY_MS = Number(process.env.OFF_DELAY_MS || 280);
const MAX_PAGES = Number(process.env.OFF_BRAND_PAGES || 4);
const UA = {
  "User-Agent": "InvoiceOCR/1.0 (convenience catalog; https://invoice-ocr.local)",
  Accept: "application/json",
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url, attempt = 0) {
  const response = await fetch(url, { headers: UA, redirect: "follow" });
  if ((response.status === 429 || response.status >= 500) && attempt < 5) {
    await sleep(1500 * (attempt + 1));
    return fetchJson(url, attempt + 1);
  }
  if (!response.ok) throw new Error(`OFF ${response.status} ${url}`);
  return response.json();
}

function fromOff(product, category) {
  const upc = normalizeGtin(product.code || "");
  if (!isValidGtin(upc) || upc.startsWith("200")) return null;
  const item_name = pickOffProductName(product);
  if (item_name.length < 3) return null;
  return {
    upc,
    item_name: item_name.slice(0, 240),
    brand: String(product.brands || "").split(",")[0].trim().slice(0, 80) || item_name.split(/\s+/)[0],
    description: product.categories || null,
    pack_size: product.quantity || null,
    size: extractSize(product.quantity) || extractSize(item_name) || null,
    category,
    source: "open_food_facts",
    weight: 14,
    name_normalized: normalizeName(item_name),
  };
}

async function upsertRows(rows) {
  if (!rows.length) return 0;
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
      item.size || extractSize(item.pack_size) || extractSize(item.item_name) || null,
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
       brand = COALESCE(EXCLUDED.brand, upc_database.brand),
       pack_size = COALESCE(EXCLUDED.pack_size, upc_database.pack_size),
       size = COALESCE(upc_database.size, EXCLUDED.size),
       weight = GREATEST(upc_database.weight, EXCLUDED.weight)`,
    params
  );
  return rows.length;
}

export async function loadConvenienceCatalog() {
  const existing = await query("SELECT upc FROM upc_database");
  const seen = new Set(existing.rows.map((row) => normalizeGtin(row.upc)));
  let imported = 0;

  const staples = [...ethnicStaplesReal(), ...tobaccoStaplesReal()].filter((row) => !seen.has(normalizeGtin(row.upc)));
  imported += await upsertRows(staples);
  staples.forEach((row) => seen.add(normalizeGtin(row.upc)));
  process.stdout.write(`staples +${staples.length}\n`);

  for (const [brand, category] of CONVENIENCE_BRAND_FEEDS) {
    let added = 0;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const url = `${HOST}/api/v2/search?brands_tags=${encodeURIComponent(brand)}&page_size=${PAGE_SIZE}&page=${page}&fields=code,product_name,product_name_en,product_name_es,generic_name,brands,quantity,categories`;
      let data;
      try {
        data = await fetchJson(url);
      } catch (err) {
        process.stdout.write(`  skip ${brand} p${page}: ${err.message}\n`);
        break;
      }
      const batch = [];
      for (const product of data.products || []) {
        const row = fromOff(product, category);
        if (!row || seen.has(row.upc)) continue;
        seen.add(row.upc);
        batch.push(row);
      }
      added += await upsertRows(batch);
      if ((data.products || []).length < PAGE_SIZE) break;
      await sleep(DELAY_MS);
    }
    imported += added;
    process.stdout.write(`  ${brand} +${added} seen=${seen.size}\n`);
    await sleep(DELAY_MS);
  }

  await cacheDel(UPC_CACHE_KEY);
  invalidateProductCache();
  const total = (await query("SELECT COUNT(*)::int AS n FROM upc_database")).rows[0].n;
  const brands = (
    await query(
      `SELECT LOWER(brand) AS brand, COUNT(*)::int AS n
       FROM upc_database
       WHERE brand IS NOT NULL AND brand <> ''
       GROUP BY 1
       ORDER BY n DESC
       LIMIT 20`
    )
  ).rows;
  return { imported, total, top_brands: brands };
}

if (process.argv[1] && process.argv[1].endsWith("loadConvenienceCatalog.js")) {
  loadConvenienceCatalog()
    .then(async (result) => {
      console.log(JSON.stringify(result, null, 2));
      await pool.end();
    })
    .catch(async (err) => {
      console.error(err);
      await pool.end().catch(() => {});
      process.exit(1);
    });
}
