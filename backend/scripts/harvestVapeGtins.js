/**
 * Harvest published vape GTINs from Open Products Facts / Open Food Facts,
 * reclassify rows already in upc_database, and enrich via Go-UPC barcode lookup.
 * Go-UPC has no name search (GET /api/v1/code/:code only). Do not invent codes.
 *
 *   node scripts/harvestVapeGtins.js
 */
import dotenv from "dotenv";
dotenv.config();
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.REDIS_URL;

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool, query } from "../lib/db.js";
import { isValidGtin, normalizeGtin } from "../lib/gtin.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { extractSize } from "../services/sizeExtractorService.js";
import { isGoUpcConfigured, lookupCode } from "../services/goUpcService.js";
import { invalidateProductCache } from "../services/upcMatcher.js";
import { seedUniversalMatching } from "./seedUniversalMatching.js";
import { harvestStateDirectories } from "./harvestVapeDirectories.js";
import { isVapeProduct, parseVapeMetadata } from "../lib/vapeMeta.js";
import { pickOffProductName } from "../lib/catalogName.js";
import { canonicalFlavor, primaryFlavorFrom } from "../lib/flavorCanonical.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OFF_HOST = process.env.OFF_HOST || "https://world.openfoodfacts.net";
const OPF_HOST = process.env.OPF_HOST || "https://world.openproductsfacts.org";
const PAGE_SIZE = Number(process.env.VAPE_PAGE_SIZE || 100);
const DELAY_MS = Number(process.env.VAPE_DELAY_MS || 220);
const GOUPC_ENRICH_MAX = Number(process.env.VAPE_GOUPC_MAX || 80);
const TARGET = Number(process.env.VAPE_TARGET || 5000);
const JUNK_UPCS = [
  "1787419288567",
  "1787419318712",
  "888419318712",
  "888419376186",
  "888419288567",
  "107508946",
  "814285000111",
];
const UA = {
  "User-Agent": "InvoiceOCR/1.0 (vape-gtin-harvest; local convenience catalog)",
  Accept: "application/json",
};

const SEARCH_TERMS = [
  "elf bar",
  "elfbar",
  "lost mary",
  "lostmary",
  "geek bar",
  "geekbar",
  "juul",
  "hyde edge",
  "breeze pro",
  "breeze plus",
  "flum float",
  "foger",
  "e-cigarette",
  "e-cig",
  "disposable vape",
  "e-liquid",
  "eliquid",
  "nicotine salt",
  "vape juice",
  "pod salt",
  "vaporesso",
  "geekvape",
  "vuse",
  "njoy",
  "elux",
  "funky republic",
  "elfbar bc5000",
  "lost mary os5000",
  "geek bar pulse",
  "88 vape",
  "ivg salt",
  "bar juice",
  "caliburn",
  "voopoo",
  "relx",
  "ske crystal",
  "bm600",
  "fume extra",
  "puff bar",
  "air bar",
];

const CATEGORY_FEEDS = [
  [OPF_HOST, "electronic-cigarettes"],
  [OPF_HOST, "e-liquids"],
  [OPF_HOST, "electronic-cigarette-refills"],
  [OFF_HOST, "electronic-cigarettes"],
  [OFF_HOST, "e-liquids"],
];

const OPF_CSV = process.env.OPF_CSV || "/tmp/opf-products.csv.gz";
const OPF_JSONL = process.env.OPF_JSONL || "/tmp/opf.jsonl.gz";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJson(url) {
  const response = await fetch(url, { headers: UA, signal: AbortSignal.timeout(25000), redirect: "follow" });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`${response.status} ${text.slice(0, 140)}`);
  }
  return response.json();
}

function fromOffProduct(product, source) {
  const upc = normalizeGtin(product.code);
  if (!isValidGtin(upc)) return null;
  const item_name = pickOffProductName(product) || String(product.product_name || "").trim();
  if (item_name.length < 3) return null;
  const row = {
    upc,
    item_name: item_name.slice(0, 240),
    brand: String(product.brands || item_name.split(/\s+/)[0]).split(",")[0].trim().slice(0, 80),
    description: product.generic_name || product.quantity || product.categories || null,
    pack_size: product.quantity || null,
    size: extractSize(product.quantity) || extractSize(item_name) || null,
    category: "Vapes",
    source,
    weight: 16,
    name_normalized: normalizeName(item_name),
  };
  if (!isVapeProduct(row)) return null;
  const meta = parseVapeMetadata(row);
  return {
    ...row,
    ...meta,
    flavor: primaryFlavorFrom(row) || "original",
    original_flavor: canonicalFlavor(row.item_name) ? primaryFlavorFrom(row) : null,
  };
}

async function upsertVape(row) {
  const size = row.size || extractSize(row.item_name) || extractSize(row.pack_size);
  await query(
    `INSERT INTO upc_database (
       upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized,
       flavor, original_flavor, size_value, size_unit, nicotine_strength_mg, device_type,
       validation_status, validated_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,'Vapes',$7,$8,$9,$10,$11,$12,$13,$14,$15,'valid', NOW())
     ON CONFLICT (upc) DO UPDATE SET
       item_name = CASE
         WHEN upc_database.source IN ('user_correction') THEN upc_database.item_name
         WHEN lower(COALESCE(upc_database.category,'')) = 'vapes' AND length(upc_database.item_name) >= length(EXCLUDED.item_name)
           THEN upc_database.item_name
         ELSE EXCLUDED.item_name
       END,
       brand = COALESCE(EXCLUDED.brand, upc_database.brand),
       description = COALESCE(EXCLUDED.description, upc_database.description),
       pack_size = COALESCE(EXCLUDED.pack_size, upc_database.pack_size),
       size = COALESCE(upc_database.size, EXCLUDED.size),
       category = 'Vapes',
       flavor = COALESCE(upc_database.flavor, EXCLUDED.flavor),
       size_value = COALESCE(upc_database.size_value, EXCLUDED.size_value),
       size_unit = COALESCE(upc_database.size_unit, EXCLUDED.size_unit),
       nicotine_strength_mg = COALESCE(upc_database.nicotine_strength_mg, EXCLUDED.nicotine_strength_mg),
       device_type = COALESCE(upc_database.device_type, EXCLUDED.device_type),
       weight = GREATEST(upc_database.weight, EXCLUDED.weight),
       name_normalized = CASE WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.name_normalized ELSE EXCLUDED.name_normalized END,
       source = CASE
         WHEN upc_database.source IN ('user_correction','seed','go_upc') THEN upc_database.source
         ELSE EXCLUDED.source
       END,
       validation_status = CASE
         WHEN COALESCE(upc_database.validation_status,'') = 'rejected' THEN upc_database.validation_status
         ELSE 'valid'
       END,
       validated_at = NOW()`,
    [
      row.upc,
      row.item_name,
      row.brand,
      row.description,
      row.pack_size,
      size,
      row.source,
      row.weight || 16,
      row.name_normalized || normalizeName(row.item_name),
      row.flavor || "original",
      row.original_flavor,
      row.size_value,
      row.size_unit,
      row.nicotine_strength_mg,
      row.device_type,
    ]
  );
}

async function pullSearch(host, term, seen, label, maxPages = 8) {
  let imported = 0;
  for (let page = 1; page <= maxPages && seen.size < TARGET + 2000; page += 1) {
    const url = `${host}/cgi/search.pl?action=process&search_terms=${encodeURIComponent(term)}&json=1&page_size=${PAGE_SIZE}&page=${page}`;
    let data;
    try {
      data = await fetchJson(url);
    } catch (err) {
      console.warn(`skip ${label} p${page}: ${err.message}`);
      break;
    }
    const products = data.products || [];
    for (const product of products) {
      const row = fromOffProduct(product, host.includes("openproductsfacts") ? "open_products_facts" : "open_food_facts");
      if (!row || seen.has(row.upc)) continue;
      seen.add(row.upc);
      await upsertVape(row);
      imported += 1;
    }
    process.stdout.write(`  ${label} p${page} +${imported} seen=${seen.size}\n`);
    if (products.length < PAGE_SIZE) break;
    await sleep(DELAY_MS);
  }
  return imported;
}

async function pullFacet(host, slug, seen, maxPages = 12) {
  let imported = 0;
  for (let page = 1; page <= maxPages && seen.size < TARGET + 2000; page += 1) {
    const url = `${host}/facets/categories/${slug}.json?page_size=${PAGE_SIZE}&page=${page}`;
    let data;
    try {
      data = await fetchJson(url);
    } catch (err) {
      console.warn(`skip facet ${slug} p${page}: ${err.message}`);
      break;
    }
    const products = data.products || [];
    for (const product of products) {
      const row = fromOffProduct(product, host.includes("openproductsfacts") ? "open_products_facts" : "open_food_facts");
      if (!row || seen.has(row.upc)) continue;
      seen.add(row.upc);
      await upsertVape(row);
      imported += 1;
    }
    process.stdout.write(`  facet ${slug} p${page} imported=${imported} seen=${seen.size}\n`);
    if (products.length < PAGE_SIZE) break;
    await sleep(DELAY_MS);
  }
  return imported;
}

const EXISTING_SQL = `
  (
    item_name ~* '\\y(elf[[:space:]-]?bar|elfbar|elfliq|lost[[:space:]-]?mary|lostmary|geek[[:space:]-]?bar|geekvape|\\yjuul\\y|hyde[[:space:]-]?(edge|plus)|breeze[[:space:]-]?(pro|plus)|vaporesso|e-?liquid|eliquid|e-?cig|disposable vape|vape juice|nicotine salt|bc5000|os5000|bm600|elux|\\yvuse\\y|njoy[[:space:]-]?(ace|pod)|88[[:space:]-]?vape|flum[[:space:]-]?float|foger|vozol|hayati|ivg salt|pod salt)\\y'
    OR brand ~* '\\y(elf[[:space:]-]?bar|elfbar|lost[[:space:]-]?mary|\\yjuul\\y|geek[[:space:]-]?bar|vaporesso|geekvape|88[[:space:]-]?vape|\\yvuse\\y|njoy|vozol)\\y'
    OR lower(category) IN ('vapes','vape')
  )
  AND item_name !~* '(belfonte|self.?rising|vapeur|almond breeze|febreeze|protein puff|built puff|juice bar|saumon|lardons)'
`;

async function reclassifyExisting() {
  const { rows } = await query(
    `SELECT upc, item_name, brand, description, pack_size, size, category, source
     FROM upc_database
     WHERE ${EXISTING_SQL}`
  );
  let n = 0;
  for (const row of rows) {
    if (!isVapeProduct(row)) continue;
    const meta = parseVapeMetadata(row);
    await query(
      `UPDATE upc_database SET
         category = 'Vapes',
         nicotine_strength_mg = COALESCE(nicotine_strength_mg, $2),
         device_type = COALESCE(device_type, $3),
         size = COALESCE(size, $4),
         size_value = COALESCE(size_value, $5),
         size_unit = COALESCE(size_unit, $6),
         flavor = COALESCE(flavor, $7)
       WHERE upc = $1`,
      [
        row.upc,
        meta.nicotine_strength_mg,
        meta.device_type,
        meta.size,
        meta.size_value,
        meta.size_unit,
        primaryFlavorFrom(row) || "original",
      ]
    );
    n += 1;
  }
  return { scanned: rows.length, reclassified: n };
}

async function enrichViaGoUpc(limit = GOUPC_ENRICH_MAX) {
  if (!isGoUpcConfigured()) return { enriched: 0, skipped: "no_api_key" };
  const { rows } = await query(
    `SELECT upc, item_name, brand, pack_size, size, description
     FROM upc_database
     WHERE lower(category) = 'vapes'
       AND gtin_check_digit_ok(upc)
       AND (nicotine_strength_mg IS NULL OR device_type IS NULL OR size IS NULL)
     ORDER BY weight DESC NULLS LAST
     LIMIT $1`,
    [limit]
  );
  let enriched = 0;
  for (const row of rows) {
    try {
      const live = await lookupCode(row.upc, { queryName: row.item_name });
      if (!live) continue;
      const meta = parseVapeMetadata({ ...row, ...live, item_name: live.item_name || row.item_name });
      await query(
        `UPDATE upc_database SET
           category = 'Vapes',
           nicotine_strength_mg = COALESCE($2, nicotine_strength_mg),
           device_type = COALESCE($3, device_type),
           size = COALESCE(size, $4),
           pack_size = COALESCE(pack_size, $5),
           brand = COALESCE(brand, $6),
           description = COALESCE(description, $7)
         WHERE upc = $1`,
        [
          row.upc,
          meta.nicotine_strength_mg,
          meta.device_type,
          meta.size,
          live.pack_size || row.pack_size,
          live.brand,
          live.description,
        ]
      );
      enriched += 1;
    } catch (err) {
      console.warn(`Go-UPC ${row.upc}: ${err.message}`);
    }
  }
  return { enriched, attempted: rows.length };
}

export async function deleteJunkBarcodes() {
  const deleted = await query(
    `DELETE FROM upc_database
     WHERE upc = ANY($1::text[])
        OR item_name ILIKE 'Go-UPC demo%'
        OR item_name ILIKE '%ethnic-moat%'
     RETURNING upc`,
    [JUNK_UPCS]
  );
  return deleted.rows.map((row) => row.upc);
}

export async function demoteFalseVapes() {
  const { rows } = await query(
    `SELECT upc, item_name, brand, description, category, source, device_type
     FROM upc_database
     WHERE lower(category) IN ('vapes','vape')`
  );
  const keepSource = new Set(["ncdor", "wisconsin_dor", "louisiana_atc", "state_vapor_directory", "curated"]);
  let demoted = 0;
  for (const row of rows) {
    if (keepSource.has(row.source)) continue;
    if (isVapeProduct(row)) continue;
    await query(
      `UPDATE upc_database SET
         category = 'Grocery',
         device_type = NULL,
         nicotine_strength_mg = NULL,
         validation_notes = COALESCE(validation_notes, 'Demoted: not a vape product')
       WHERE upc = $1`,
      [row.upc]
    );
    demoted += 1;
  }
  return { scanned: rows.length, demoted };
}

async function upsertFromDump(product, source, seen) {
  const row = fromOffProduct(product, source);
  if (!row || seen.has(row.upc)) return false;
  seen.add(row.upc);
  await upsertVape(row);
  return true;
}

async function pullOpfCsv(seen) {
  if (!fs.existsSync(OPF_CSV)) return 0;
  const { createInterface } = await import("readline");
  const zlib = await import("zlib");
  const stream = fs.createReadStream(OPF_CSV).pipe(zlib.createGunzip());
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let header = null;
  let imported = 0;
  let n = 0;
  for await (const line of rl) {
    n += 1;
    const cols = line.split("\t");
    if (!header) {
      header = cols;
      continue;
    }
    const product = {};
    for (let i = 0; i < header.length && i < cols.length; i += 1) {
      if (["code", "product_name", "generic_name", "brands", "categories", "quantity"].includes(header[i])) {
        product[header[i]] = cols[i];
      }
    }
    if (await upsertFromDump(product, "open_products_facts", seen)) imported += 1;
    if (n % 20000 === 0) process.stdout.write(`  opf csv ${n} imported=${imported} seen=${seen.size}\n`);
  }
  process.stdout.write(`  opf csv done rows=${n} imported=${imported}\n`);
  return imported;
}

async function pullOpfJsonl(seen) {
  if (!fs.existsSync(OPF_JSONL)) return 0;
  const zlib = await import("zlib");
  const { createInterface } = await import("readline");
  const stream = fs.createReadStream(OPF_JSONL).pipe(zlib.createGunzip());
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let imported = 0;
  for await (const line of rl) {
    if (!line.trim()) continue;
    let product;
    try {
      product = JSON.parse(line);
    } catch {
      continue;
    }
    if (await upsertFromDump(product, "open_products_facts", seen)) imported += 1;
  }
  process.stdout.write(`  opf jsonl imported=${imported} seen=${seen.size}\n`);
  return imported;
}

async function pullUpcitemdb(seen) {
  if (!process.env.VAPE_UPCITEMDB) return 0;
  const terms = [
    "juul virginia tobacco pods",
    "vuse alto golden tobacco",
    "njoy ace menthol pods",
    "elfbar 600 blueberry",
    "88 vape cola 10ml",
  ];
  let imported = 0;
  for (const term of terms) {
    try {
      const url = `https://api.upcitemdb.com/prod/trial/search?s=${encodeURIComponent(term)}`;
      const data = await fetchJson(url);
      for (const item of data.items || []) {
        const upc = normalizeGtin(item.upc || item.ean);
        if (!isValidGtin(upc) || seen.has(upc)) continue;
        const row = fromOffProduct(
          {
            code: upc,
            product_name: item.title,
            brands: item.brand,
            quantity: item.size,
            categories: item.category,
          },
          "upcitemdb"
        );
        if (!row) continue;
        seen.add(row.upc);
        await upsertVape(row);
        imported += 1;
      }
    } catch (err) {
      console.warn(`upcitemdb ${term}: ${err.message}`);
    }
    await sleep(6500);
  }
  return imported;
}

async function cleanupInvalid() {
  const rejected = await query(
    `UPDATE upc_database
     SET validation_status = 'rejected',
         validated_at = NOW(),
         validation_notes = COALESCE(validation_notes, 'Invalid GS1 check digit')
     WHERE lower(category) = 'vapes' AND NOT gtin_check_digit_ok(upc)
     RETURNING upc`
  );
  const empty = await query(
    `UPDATE upc_database
     SET validation_status = 'review',
         validated_at = NOW(),
         validation_notes = COALESCE(validation_notes, 'Vape row missing nicotine or device type')
     WHERE lower(category) = 'vapes'
       AND gtin_check_digit_ok(upc)
       AND (nicotine_strength_mg IS NULL OR device_type IS NULL)
       AND COALESCE(validation_status,'') IS DISTINCT FROM 'rejected'`
  );
  return { invalid_rejected: rejected.rowCount, missing_fields_review: empty.rowCount };
}

export async function harvestVapeGtins() {
  await seedUniversalMatching();
  const junk = await deleteJunkBarcodes();
  const demoted = await demoteFalseVapes();
  const existing = await reclassifyExisting();
  const seenRows = (await query(`SELECT upc FROM upc_database WHERE lower(category) = 'vapes'`)).rows;
  const seen = new Set(seenRows.map((row) => normalizeGtin(row.upc)).filter(Boolean));
  let imported = 0;
  imported += await pullOpfCsv(seen);
  imported += await pullOpfJsonl(seen);
  imported += await harvestStateDirectories(seen);
  if (!process.env.VAPE_SKIP_SEARCH) {
    for (const [host, slug] of CATEGORY_FEEDS) {
      imported += await pullFacet(host, slug, seen);
    }
    for (const term of SEARCH_TERMS) {
      imported += await pullSearch(OPF_HOST, term, seen, `opf ${term}`, 3);
      imported += await pullSearch(OFF_HOST, term, seen, `off ${term}`, 2);
    }
  }
  imported += await pullUpcitemdb(seen);
  const goupc = await enrichViaGoUpc();
  const cleaned = await cleanupInvalid();
  const demotedAfter = await demoteFalseVapes();
  invalidateProductCache();
  const counts = (
    await query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE gtin_check_digit_ok(upc))::int AS valid_gtin,
         COUNT(*) FILTER (WHERE nicotine_strength_mg IS NOT NULL)::int AS with_nicotine,
         COUNT(*) FILTER (WHERE device_type IS NOT NULL)::int AS with_device,
         COUNT(*) FILTER (WHERE size IS NOT NULL AND btrim(size) <> '')::int AS with_size
       FROM upc_database WHERE lower(category) = 'vapes'`
    )
  ).rows[0];
  const report = {
    junk_deleted: junk,
    demoted,
    demoted_after: demotedAfter,
    existing,
    imported,
    goupc,
    cleaned,
    counts,
    target: TARGET,
    note: "Go-UPC HTML/API name search returns 400 Invalid Value (barcode-only). Extra GTINs come from NCDOR, Wisconsin DOR, Louisiana ATC published directories, then Open Products/Food Facts. Grocery false positives were demoted. GTINs were not invented.",
  };
  const out = path.join(__dirname, "../reports/vape-harvest.json");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  return report;
}

if (process.argv[1] && process.argv[1].endsWith("harvestVapeGtins.js")) {
  harvestVapeGtins()
    .then(async (report) => {
      console.log(JSON.stringify(report, null, 2));
      await pool.end();
    })
    .catch(async (err) => {
      console.error(err);
      await pool.end().catch(() => {});
      process.exit(1);
    });
}
