import dotenv from "dotenv";
dotenv.config();

import { pool, query } from "../lib/db.js";
import { UPC_CACHE_KEY } from "../lib/config.js";
import { cacheDel } from "../services/cacheService.js";
import { invalidateProductCache } from "../services/upcMatcher.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { isValidGtin, normalizeGtin } from "../lib/gtin.js";
import { tobaccoStaplesReal } from "../db/tobaccoStaplesReal.js";
import { CONVENIENCE_BRAND_FEEDS } from "../db/convenienceBrandFeeds.js";
import { extractSize } from "../services/sizeExtractorService.js";
import { pickOffProductName } from "../lib/catalogName.js";

const HOST = process.env.OFF_HOST || "https://world.openfoodfacts.net";
const OPF_HOST = process.env.OPF_HOST || "https://world.openproductsfacts.org";

const TARGET = Number(process.env.OFF_TARGET || 20000);
const HARD_CAP = Number(process.env.OFF_HARD_CAP || 25000);
const PAGE_SIZE = Number(process.env.OFF_PAGE_SIZE || 100);
const DELAY_MS = Number(process.env.OFF_DELAY_MS || 220);
const FILL_GAPS = process.env.OFF_FILL_GAPS !== "0";
const UA = {
  "User-Agent": "InvoiceOCR/1.0 (convenience catalog; https://invoice-ocr.local)",
  Accept: "application/json",
};

const CATEGORY_MINS = {
  Candy: 500,
  Frozen: 400,
  Dairy: 400,
  Tobacco: 40,
  Bakery: 250,
  Grocery: 800,
};

const WEAK = new Set(Object.keys(CATEGORY_MINS));

/** Country-filtered searches first so US/MX convenience SKUs win over EU volume. */
const COUNTRY_CATEGORY_FEEDS = [
  ["candies", "Candy", ["united-states", "mexico"]],
  ["chocolates", "Candy", ["united-states", "mexico"]],
  ["chocolate-bars", "Candy", ["united-states"]],
  ["confectioneries", "Candy", ["united-states"]],
  ["gummy-candies", "Candy", ["united-states"]],
  ["chewing-gum", "Candy", ["united-states"]],
  ["ice-creams", "Frozen", ["united-states", "mexico"]],
  ["ice-creams-and-sorbets", "Frozen", ["united-states"]],
  ["frozen-desserts", "Frozen", ["united-states"]],
  ["frozen-pizzas", "Frozen", ["united-states"]],
  ["frozen-ready-made-meals", "Frozen", ["united-states"]],
  ["prepared-meals", "Frozen", ["united-states"]],
  ["milks", "Dairy", ["united-states", "mexico"]],
  ["yogurts", "Dairy", ["united-states", "mexico"]],
  ["cheeses", "Dairy", ["united-states"]],
  ["cream-cheeses", "Dairy", ["united-states"]],
  ["cigarettes", "Tobacco", ["united-states"]],
  ["breads", "Bakery", ["united-states", "mexico"]],
  ["sauces", "Grocery", ["united-states", "mexico"]],
];

const BRAND_FEEDS = CONVENIENCE_BRAND_FEEDS;

const VOLUME_CATEGORY_FEEDS = [
  ["sodas", "Beverages"],
  ["crisps", "Snacks"],
  ["cookies", "Snacks"],
  ["nuts", "Snacks"],
  ["bottled-waters", "Beverages"],
  ["coffees", "Grocery"],
  ["teas", "Beverages"],
  ["beers", "Alcohol"],
  ["energy-drinks", "Energy"],
];

const SEARCH_FEEDS = [
  ["snickers", "Candy"],
  ["reeses peanut butter", "Candy"],
  ["kit kat", "Candy"],
  ["skittles", "Candy"],
  ["m&m", "Candy"],
  ["twix", "Candy"],
  ["hershey bar", "Candy"],
  ["hot tamales", "Candy"],
  ["sour patch", "Candy"],
  ["ice cream", "Frozen"],
  ["ben jerry", "Frozen"],
  ["haagen dazs", "Frozen"],
  ["totinos", "Frozen"],
  ["di giornos", "Frozen"],
  ["hot pockets", "Frozen"],
  ["frozen pizza", "Frozen"],
  ["marlboro", "Tobacco"],
  ["newport cigarettes", "Tobacco"],
  ["camel cigarettes", "Tobacco"],
  ["swisher sweets", "Tobacco"],
  ["copenhagen", "Tobacco"],
  ["cafe bustelo", "Grocery"],
  ["la lechera", "Grocery"],
];

const TOBACCO_OPF_SEARCHES = ["marlboro", "newport", "camel cigarettes", "swisher", "copenhagen", "grizzly", "pall mall"];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function mapCategory(raw, fallback) {
  const text = String(raw || "").toLowerCase();
  if (/tobacco|cigar|cigarette|nicotine|heatstick/.test(text)) return "Tobacco";
  if (/(?<!root |ginger )(\bbeer\b|seltzer|alcohol|wine|spirit|\bmalt\b|tequila|vodka)/.test(text)) {
    return "Alcohol";
  }
  if (/energy drink|energy-drink/.test(text)) return "Energy";
  if (/candy|candies|chocolate bar|confection|gummy|gummies|skittle|snicker|bonbon|chewing gum/.test(text)) {
    return "Candy";
  }
  if (/ice cream|ice-cream|frozen pizza|frozen dessert|pizza roll|hot pocket|\bfrozen\b/.test(text)) {
    return "Frozen";
  }
  if (/yogurt|yoghurt|cream cheese|cottage cheese|\bcheeses\b|\bmilks\b/.test(text)) return "Dairy";
  if (WEAK.has(fallback)) return fallback;
  if (/soda|soft drink|beverage|water|juice|tea|coffee|nectar/.test(text)) return "Beverages";
  if (/chip|crisp|snack|pretzel|popcorn|cookie|biscuit|\bnuts\b|takis/.test(text)) return "Snacks";
  if (/bread|bakery|pastry|bimbo|marinela/.test(text)) return "Bakery";
  return fallback || "Grocery";
}

function fromOffProduct(product, fallbackCategory) {
  const code = String(product.code || "").replace(/\D/g, "");
  if (!code || code.startsWith("200")) return null;
  const upc = normalizeGtin(code);
  if (!isValidGtin(upc)) return null;
  const item_name = pickOffProductName(product);
  if (item_name.length < 3) return null;
  const countries = `${product.countries || ""} ${(product.countries_tags || []).join(" ")}`.toLowerCase();
  const usWeight = /united-states|en:us|usa|mexico|canada/.test(countries) ? 14 : 9;
  if (/chocolat/.test(item_name.toLowerCase()) && /cigarette/.test(item_name.toLowerCase())) return null;
  const extraNames = [product.product_name, product.product_name_en, product.product_name_es, product.generic_name]
    .map((value) => String(value || "").replace(/\s+/g, " ").trim())
    .filter((value) => value && value !== item_name);
  return {
    upc,
    item_name: item_name.slice(0, 240),
    brand: String(product.brands || item_name.split(/\s+/)[0]).split(",")[0].trim().slice(0, 80),
    description: extraNames[0] || product.generic_name || product.categories || null,
    pack_size: product.quantity || null,
    size: extractSize(product.quantity) || extractSize(item_name) || null,
    category: mapCategory(`${product.categories} ${product.categories_tags || ""} ${item_name}`, fallbackCategory),
    source: "open_food_facts",
    weight: usWeight,
    name_normalized: normalizeName(item_name),
  };
}

async function fetchJson(url, attempt = 0) {
  const response = await fetch(url, { headers: UA, redirect: "follow" });
  if ((response.status === 401 || response.status === 429 || response.status >= 500) && attempt < 6) {
    const wait = response.status === 401 ? 12000 * (attempt + 1) : 1600 * (attempt + 1);
    console.warn(`OFF ${response.status} retry in ${wait}ms ${url}`);
    await sleep(wait);
    return fetchJson(url, attempt + 1);
  }
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`OFF ${response.status}: ${text.slice(0, 140)}`);
  }
  const contentType = response.headers.get("content-type") || "";
  if (!contentType.includes("json")) {
    const text = await response.text();
    throw new Error(`OFF non-json: ${text.slice(0, 140)}`);
  }
  return response.json();
}

async function upsertBatch(products) {
  if (!products.length) return 0;
  const values = [];
  const params = [];
  products.forEach((item, index) => {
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
       item_name = CASE WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.item_name ELSE EXCLUDED.item_name END,
       brand = COALESCE(EXCLUDED.brand, upc_database.brand),
       description = COALESCE(EXCLUDED.description, upc_database.description),
       pack_size = COALESCE(EXCLUDED.pack_size, upc_database.pack_size),
       size = COALESCE(upc_database.size, EXCLUDED.size),
       category = CASE
         WHEN upc_database.source IN ('user_correction','seed','go_upc') THEN upc_database.category
         ELSE EXCLUDED.category
       END,
       weight = GREATEST(upc_database.weight, EXCLUDED.weight),
       name_normalized = CASE WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.name_normalized ELSE EXCLUDED.name_normalized END,
       source = CASE
         WHEN upc_database.source IN ('user_correction','seed','go_upc') THEN upc_database.source
         ELSE EXCLUDED.source
       END`,
    params
  );
  return products.length;
}

async function categoryCount(category) {
  const { rows } = await query("SELECT COUNT(*)::int AS n FROM upc_database WHERE category = $1", [category]);
  return rows[0].n;
}

function wantMore(seen, fallbackCategory) {
  if (fallbackCategory === "Tobacco") return true;
  if (seen.size >= HARD_CAP) return false;
  if (FILL_GAPS && WEAK.has(fallbackCategory)) return true;
  if (WEAK.has(fallbackCategory) && seen.size >= TARGET) return true;
  return seen.size < TARGET;
}

async function ingestProducts(products, fallbackCategory, seen) {
  const batch = [];
  for (const product of products) {
    const row = fromOffProduct(product, fallbackCategory);
    if (!row || seen.has(row.upc)) continue;
    seen.add(row.upc);
    batch.push(row);
  }
  return upsertBatch(batch);
}

async function pullSearchUrl(url, fallbackCategory, seen, label, maxPages) {
  let imported = 0;
  for (let page = 1; page <= maxPages && wantMore(seen, fallbackCategory); page += 1) {
    if (FILL_GAPS && WEAK.has(fallbackCategory)) {
      const n = await categoryCount(fallbackCategory);
      if (n >= CATEGORY_MINS[fallbackCategory] && page > 1) break;
    }
    let data;
    try {
      data = await fetchJson(`${url}${url.includes("?") ? "&" : "?"}page_size=${PAGE_SIZE}&page=${page}`);
    } catch (err) {
      console.warn(`skip ${label} p${page}: ${err.message}`);
      break;
    }
    const products = data.products || [];
    const added = await ingestProducts(products, fallbackCategory, seen);
    imported += added;
    process.stdout.write(`  ${label} p${page} +${added} seen=${seen.size}\n`);
    if (products.length < PAGE_SIZE) break;
    await sleep(DELAY_MS);
  }
  return imported;
}

async function pullCountryCategory(slug, fallbackCategory, country, seen) {
  const url = `${HOST}/cgi/search.pl?action=process&tagtype_0=categories&tag_contains_0=contains&tag_0=${encodeURIComponent(slug)}&tagtype_1=countries&tag_contains_1=contains&tag_1=${encodeURIComponent(country)}&json=1`;
  return pullSearchUrl(url, fallbackCategory, seen, `${slug}/${country}`, 20);
}

async function pullFacet(kind, slug, fallbackCategory, seen) {
  const path = kind === "brand" ? `facets/brands/${slug}.json` : `facets/categories/${slug}.json`;
  return pullSearchUrl(`${HOST}/${path}`, fallbackCategory, seen, path, 12);
}

async function pullTerm(host, term, fallbackCategory, seen, label) {
  const url = `${host}/cgi/search.pl?action=process&search_terms=${encodeURIComponent(term)}&json=1`;
  return pullSearchUrl(url, fallbackCategory, seen, label, 8);
}

async function reclassifyConvenienceRows() {
  const candy = await query(
    `UPDATE upc_database SET category = 'Candy'
     WHERE source = 'open_food_facts'
       AND category <> 'Candy'
       AND category NOT IN ('Alcohol','Tobacco')
       AND (
         description ~* 'cand(y|ies)|chocolate|confection|gummy|gummies|bonbon|chewing gum'
         OR item_name ~* 'candy|candies|gummy|gummies|skittles|snickers|reeses|m&m|kit ?kat|twix|hershey'
       )
       AND item_name !~* 'chocolate milk|hot chocolate|cocoa mix|syrup|sauce'
       AND COALESCE(description,'') !~* 'beverages|soft drinks|milks'`
  );
  const frozen = await query(
    `UPDATE upc_database SET category = 'Frozen'
     WHERE source = 'open_food_facts'
       AND category <> 'Frozen'
       AND (
         description ~* 'ice cream|ice-cream|frozen pizza|frozen dessert|frozen meals|frozen ready'
         OR item_name ~* 'ice cream|frozen pizza|hot pocket|totino|haagen|ben & jerry'
       )`
  );
  const dairy = await query(
    `UPDATE upc_database SET category = 'Dairy'
     WHERE source = 'open_food_facts'
       AND category <> 'Dairy'
       AND category NOT IN ('Frozen','Beverages','Alcohol','Candy')
       AND (
         description ~* 'yogurts|yoghurts|cheeses|milks|cream cheeses'
         OR item_name ~* 'yoplait|cream cheese|cottage cheese'
       )`
  );
  const tobacco = await query(
    `UPDATE upc_database SET category = 'Tobacco'
     WHERE source IN ('open_food_facts','curated','seed')
       AND category <> 'Tobacco'
       AND (item_name ~* 'marlboro|newport|cigarette|cigar|copenhagen|swisher' OR description ~* 'cigarette|tobacco')`
  );
  return {
    candy: candy.rowCount,
    frozen: frozen.rowCount,
    dairy: dairy.rowCount,
    tobacco: tobacco.rowCount,
  };
}

export async function loadOpenFoodFacts() {
  await query("DELETE FROM upc_database WHERE source = 'go_upc_catalog'");
  const relabeled = await reclassifyConvenienceRows();
  process.stdout.write(`reclassified ${JSON.stringify(relabeled)}\n`);
  const existing = await query("SELECT upc FROM upc_database");
  const seen = new Set(existing.rows.map((row) => normalizeGtin(row.upc)));
  let imported = 0;

  process.stdout.write(`OFF start seen=${seen.size} target=${TARGET} fillGaps=${FILL_GAPS}\n`);

  for (const [slug, category, countries] of COUNTRY_CATEGORY_FEEDS) {
    if (!wantMore(seen, category)) continue;
    if (FILL_GAPS && WEAK.has(category) && (await categoryCount(category)) >= CATEGORY_MINS[category]) continue;
    for (const country of countries) {
      imported += await pullCountryCategory(slug, category, country, seen);
      await sleep(DELAY_MS * 2);
    }
  }

  for (const [slug, category] of BRAND_FEEDS) {
    if (!wantMore(seen, category)) continue;
    imported += await pullFacet("brand", slug, category, seen);
  }

  for (const [slug, category] of VOLUME_CATEGORY_FEEDS) {
    if (seen.size >= TARGET && !WEAK.has(category)) continue;
    imported += await pullFacet("category", slug, category, seen);
  }

  for (const [term, category] of SEARCH_FEEDS) {
    if (!wantMore(seen, category)) continue;
    if (FILL_GAPS && WEAK.has(category) && (await categoryCount(category)) >= CATEGORY_MINS[category]) continue;
    imported += await pullTerm(HOST, term, category, seen, `search ${term}`);
  }

  const staples = tobaccoStaplesReal().filter((row) => !seen.has(normalizeGtin(row.upc)));
  imported += await upsertBatch(staples);
  staples.forEach((row) => seen.add(normalizeGtin(row.upc)));
  process.stdout.write(`  tobacco staples +${staples.length}\n`);

  for (const term of TOBACCO_OPF_SEARCHES) {
    imported += await pullTerm(OPF_HOST, term, "Tobacco", seen, `opf ${term}`);
  }
  imported += await pullSearchUrl(
    `${OPF_HOST}/facets/categories/cigarettes.json`,
    "Tobacco",
    seen,
    "opf cigarettes",
    8
  );

  await query(`
    UPDATE upc_database SET category = 'Dairy' WHERE category IN ('Cheese');
    UPDATE upc_database SET category = 'Beverages' WHERE category IN ('Soda','Sports & Energy Drinks');
    UPDATE upc_database SET category = 'Grocery' WHERE category IN ('Dips & Spreads','System & Power Cables');
  `);

  await cacheDel(UPC_CACHE_KEY);
  invalidateProductCache();
  const counts = (await query("SELECT source, COUNT(*)::int AS n FROM upc_database GROUP BY source ORDER BY n DESC")).rows;
  const cats = (await query("SELECT category, COUNT(*)::int AS n FROM upc_database GROUP BY category ORDER BY n DESC"))
    .rows;
  const total = counts.reduce((sum, row) => sum + row.n, 0);
  const off = counts.find((row) => row.source === "open_food_facts")?.n || 0;
  return { imported, total, off, counts, categories: cats };
}

export async function loadTobaccoSupplement() {
  const existing = await query("SELECT upc FROM upc_database");
  const seen = new Set(existing.rows.map((row) => normalizeGtin(row.upc)));
  let imported = 0;
  const staples = tobaccoStaplesReal().filter((row) => !seen.has(normalizeGtin(row.upc)));
  imported += await upsertBatch(staples);
  staples.forEach((row) => seen.add(normalizeGtin(row.upc)));
  process.stdout.write(`tobacco staples +${staples.length}\n`);
  for (const term of TOBACCO_OPF_SEARCHES) {
    imported += await pullTerm(OPF_HOST, term, "Tobacco", seen, `opf ${term}`);
  }
  imported += await pullSearchUrl(
    `${OPF_HOST}/facets/categories/cigarettes.json`,
    "Tobacco",
    seen,
    "opf cigarettes",
    8
  );
  await cacheDel(UPC_CACHE_KEY);
  invalidateProductCache();
  const n = (await query("SELECT COUNT(*)::int AS n FROM upc_database WHERE category = 'Tobacco'")).rows[0].n;
  const total = (await query("SELECT COUNT(*)::int AS n FROM upc_database")).rows[0].n;
  return { imported, tobacco: n, total };
}

if (process.argv[1] && process.argv[1].endsWith("load-openfoodfacts.js")) {
  const run = process.env.OFF_TOBACCO_ONLY === "1" ? loadTobaccoSupplement : loadOpenFoodFacts;
  run()
    .then(async (result) => {
      console.log(JSON.stringify(result, null, 2));
      await pool.end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
