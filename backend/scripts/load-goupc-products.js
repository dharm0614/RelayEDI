import dotenv from "dotenv";
dotenv.config();

import { pool, query } from "../lib/db.js";
import { UPC_CACHE_KEY } from "../lib/config.js";
import { cacheDel } from "../services/cacheService.js";
import { invalidateProductCache } from "../services/upcMatcher.js";
import { isGoUpcConfigured, lookupCode } from "../services/goUpcService.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { CONVENIENCE_QUERIES, ETHNIC_PRIORITY_QUERIES } from "../db/convenienceQueries.js";
import { ethnicStaplesReal } from "../db/ethnicStaplesReal.js";
import { tobaccoStaplesReal } from "../db/tobaccoStaplesReal.js";
import { digitsOnly, isValidGtin, normalizeGtin } from "../lib/gtin.js";

const FDC_KEY = process.env.FDC_API_KEY || "DEMO_KEY";
const FDC_BASE = "https://api.nal.usda.gov/fdc/v1/foods/search";
const TARGET = Number(process.env.GO_UPC_CATALOG_TARGET || 7500);
const LIVE_LIMIT = Number(process.env.GO_UPC_LOAD_LIMIT || 80);
const PAGE_SIZE = 50;

function mapCategory(raw) {
  const text = String(raw || "").toLowerCase();
  if (/soda|drink|beverage|water|juice|tea|coffee|energy/.test(text)) return "Beverages";
  if (/chip|snack|pretzel|popcorn|cracker/.test(text)) return "Snacks";
  if (/candy|chocolate|gum|confection/.test(text)) return "Candy";
  if (/beer|seltzer|alcohol|wine/.test(text)) return "Alcohol";
  if (/tobacco|cigar|cigarette/.test(text)) return "Tobacco";
  if (/bread|bakery|pastry/.test(text)) return "Bakery";
  if (/frozen|ice cream/.test(text)) return "Frozen";
  if (/dairy|cheese|milk|yogurt/.test(text)) return "Dairy";
  return "Grocery";
}

async function deleteFakes() {
  const result = await query("DELETE FROM upc_database WHERE source = 'go_upc_catalog'");
  return result.rowCount;
}

async function fdcRequest(url, options = {}, attempt = 0) {
  const response = await fetch(url, {
    headers: { "User-Agent": "InvoiceOCR/1.0", Accept: "application/json", ...(options.headers || {}) },
    ...options,
  });
  if (response.status === 429 && attempt < 6) {
    const wait = 4000 * (attempt + 1);
    console.warn(`FDC 429, waiting ${wait}ms`);
    await new Promise((resolve) => setTimeout(resolve, wait));
    return fdcRequest(url, options, attempt + 1);
  }
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`FDC ${response.status}: ${text.slice(0, 160)}`);
  }
  return response.json();
}

async function searchFdc(q, pageNumber) {
  const url = `${FDC_BASE}?api_key=${encodeURIComponent(FDC_KEY)}`;
  return fdcRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query: q,
      dataType: ["Branded"],
      pageSize: PAGE_SIZE,
      pageNumber,
      requireAllWords: true,
    }),
  });
}

async function listBranded(pageNumber) {
  const url = `https://api.nal.usda.gov/fdc/v1/foods/list?api_key=${encodeURIComponent(FDC_KEY)}`;
  return fdcRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      dataType: ["Branded"],
      pageSize: 200,
      pageNumber,
    }),
  });
}

function relevant(food, q) {
  const hay = `${food.description || ""} ${food.brandName || ""} ${food.brandOwner || ""}`.toLowerCase();
  const tokens = q.toLowerCase().split(/\s+/).filter((t) => t.length > 2);
  if (!tokens.length) return true;
  return tokens.some((token) => hay.includes(token));
}

function fromFdcFood(food) {
  const upc = normalizeGtin(food.gtinUpc);
  if (!isValidGtin(upc)) return null;
  const item_name = String(food.description || food.brandedFoodCategory || "").trim();
  if (!item_name) return null;
  return {
    upc,
    item_name: item_name.slice(0, 240),
    brand: food.brandName || food.brandOwner || item_name.split(/\s+/)[0],
    description: food.ingredients ? String(food.ingredients).slice(0, 400) : null,
    pack_size: food.householdServingFullText || (food.servingSize ? `${food.servingSize}${food.servingSizeUnit || ""}` : null),
    category: mapCategory(food.brandedFoodCategory || item_name),
    source: "usda_fdc",
    weight: 10,
    name_normalized: normalizeName(item_name),
  };
}

async function upsertBatch(products) {
  if (!products.length) return 0;
  const values = [];
  const params = [];
  products.forEach((item, index) => {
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
       item_name = CASE WHEN upc_database.source = 'user_correction' THEN upc_database.item_name ELSE EXCLUDED.item_name END,
       brand = COALESCE(EXCLUDED.brand, upc_database.brand),
       description = COALESCE(EXCLUDED.description, upc_database.description),
       pack_size = COALESCE(EXCLUDED.pack_size, upc_database.pack_size),
       category = COALESCE(EXCLUDED.category, upc_database.category),
       weight = GREATEST(upc_database.weight, EXCLUDED.weight),
       name_normalized = EXCLUDED.name_normalized,
       source = CASE
         WHEN upc_database.source IN ('user_correction', 'seed') THEN upc_database.source
         ELSE EXCLUDED.source
       END`,
    params
  );
  return products.length;
}

async function loadUsdaCatalog() {
  const seen = new Set();
  const existing = await query("SELECT upc FROM upc_database");
  for (const row of existing.rows) seen.add(digitsOnly(row.upc));

  let imported = 0;
  for (const q of CONVENIENCE_QUERIES) {
    if (seen.size >= TARGET) break;
    for (let page = 1; page <= 3; page += 1) {
      if (seen.size >= TARGET) break;
      let data;
      try {
        data = await searchFdc(q, page);
      } catch (err) {
        console.warn(`FDC skip ${q} p${page}:`, err.message);
        break;
      }
      const foods = data.foods || [];
      const batch = [];
      for (const food of foods) {
        if (!relevant(food, q)) continue;
        const product = fromFdcFood(food);
        if (!product || seen.has(product.upc)) continue;
        seen.add(product.upc);
        batch.push(product);
      }
      imported += await upsertBatch(batch);
      if (foods.length < PAGE_SIZE) break;
      await new Promise((resolve) => setTimeout(resolve, Number(process.env.FDC_DELAY_MS || 250)));
    }
  }

  for (let page = 1; page <= 40 && seen.size < TARGET; page += 1) {
    let foods;
    try {
      foods = await listBranded(page);
    } catch (err) {
      console.warn(`FDC list skip p${page}:`, err.message);
      break;
    }
    const rows = Array.isArray(foods) ? foods : foods.foods || [];
    const batch = [];
    for (const food of rows) {
      const product = fromFdcFood(food);
      if (!product || seen.has(product.upc)) continue;
      const hay = `${product.item_name} ${product.brand} ${product.category}`.toLowerCase();
      if (!/soda|chip|candy|drink|water|beer|snack|cookie|gum|energy|coffee|juice|bread|bean|sauce|yogurt|milk|bar|cola|tea/.test(hay)) {
        continue;
      }
      seen.add(product.upc);
      batch.push(product);
    }
    imported += await upsertBatch(batch);
    await new Promise((resolve) => setTimeout(resolve, Number(process.env.FDC_DELAY_MS || 400)));
  }
  return imported;
}

async function priorityBarcodes() {
  const seed = (await query("SELECT upc FROM upc_database WHERE source = 'seed'")).rows.map((row) => normalizeGtin(row.upc));
  const ethnic = [];
  for (const q of ETHNIC_PRIORITY_QUERIES) {
    try {
      const data = await searchFdc(q, 1);
      for (const food of (data.foods || []).slice(0, 3)) {
        const product = fromFdcFood(food);
        if (product) ethnic.push(product.upc);
      }
    } catch (err) {
      console.warn(`FDC ethnic skip ${q}:`, err.message);
    }
  }
  return [...new Set([...seed, ...ethnic])].filter((code) => isValidGtin(code) || digitsOnly(code).length >= 11);
}

async function enrichGoUpc(codes) {
  if (!isGoUpcConfigured()) {
    return { looked_up: 0, saved: 0, skipped: "GO_UPC_API_KEY missing" };
  }
  const already = new Set(
    (await query("SELECT upc FROM upc_database WHERE source = 'go_upc'")).rows.map((row) => digitsOnly(row.upc))
  );
  const called = new Set((await query("SELECT code FROM go_upc_calls")).rows.map((row) => digitsOnly(row.code)));
  let looked = 0;
  let saved = 0;
  for (const code of codes) {
    if (looked >= LIVE_LIMIT) break;
    const clean = normalizeGtin(code);
    if (already.has(clean) || already.has(clean.replace(/^0+/, "")) || called.has(clean) || called.has(clean.replace(/^0+/, ""))) continue;
    looked += 1;
    const product = await lookupCode(clean, { queryName: `catalog-load ${clean}` });
    if (product) {
      saved += 1;
      already.add(digitsOnly(product.upc));
    }
  }
  return { looked_up: looked, saved, limit: LIVE_LIMIT };
}

export async function loadGoUpcProducts() {
  const deleted = await deleteFakes();
  const staples = await upsertBatch([...ethnicStaplesReal(), ...tobaccoStaplesReal()]);
  const usda = await loadUsdaCatalog();
  const codes = await priorityBarcodes();
  const live = await enrichGoUpc(codes);
  await cacheDel(UPC_CACHE_KEY);
  invalidateProductCache();
  const counts = (await query("SELECT source, COUNT(*)::int AS n FROM upc_database GROUP BY source ORDER BY n DESC")).rows;
  const total = counts.reduce((sum, row) => sum + row.n, 0);
  return { deleted, staples, usda_imported: usda, go_upc: live, counts, total };
}

export async function runLoad() {
  const result = await loadGoUpcProducts();
  console.log(JSON.stringify(result, null, 2));
  return result;
}

if (process.argv[1] && process.argv[1].endsWith("load-goupc-products.js")) {
  runLoad()
    .then(async () => pool.end())
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
