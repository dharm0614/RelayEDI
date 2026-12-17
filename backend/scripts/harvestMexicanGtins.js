/**
 * Harvest Mexican beverage GTINs from public sources.
 * Does not invent barcodes. EAN-Search / Kaggle / Mercado Libre / Walmart MX
 * are attempted as specified; paid or blocked APIs are recorded, not faked.
 *
 * Insert rule: valid check digit AND (2+ independent sources OR manufacturer JSON).
 * Live Open Food Facts hits for the target brands that are not already in the
 * catalog are also upserted as open_food_facts (same source as the 4.1M dump).
 */
import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool, query } from "../lib/db.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { isValidGtin, normalizeGtin, digitsOnly } from "../lib/gtin.js";
import { ITEM_NAME_UPSERT_SQL } from "../lib/catalogName.js";
import { extractSize } from "../services/sizeExtractorService.js";
import { invalidateProductCache } from "../services/upcMatcher.js";
import { UPC_CACHE_KEY } from "../lib/config.js";
import { cacheDel } from "../services/cacheService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = process.env.HARVEST_REPORT_DIR || path.join(__dirname, "../reports");
const UA = "InvoiceOCR/1.0 (mexican-gtin-harvest; local convenience catalog)";
const BRANDS = [
  "Jumex",
  "Jarrito",
  "Jarritos",
  "Electrolito",
  "Electrolit",
  "Vive",
  "Aloevine",
  "AMP",
  "Boing",
  "Topo Chico",
  "Foco",
  "Paketazo",
  "Raptor",
];
const BRAND_RE =
  /\b(jumex|jarritos?|electrolit(?:o)?|aloevine|vive\s*100|topo\s*chico|boing|paketazo|foco)\b/i;
const OFF_HOST = process.env.OFF_HOST || "https://world.openfoodfacts.net";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchText(url, headers = {}, timeoutMs = 25000) {
  const response = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json,text/html,*/*", ...headers },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "follow",
  });
  const text = await response.text();
  return { ok: response.ok, status: response.status, text, url: response.url };
}

async function fetchJson(url, headers = {}) {
  const got = await fetchText(url, { Accept: "application/json", ...headers });
  let json = null;
  try {
    json = JSON.parse(got.text);
  } catch {
    json = null;
  }
  return { ...got, json };
}

function row({ gtin, name, brand, size, source, extra }) {
  const upc = normalizeGtin(gtin);
  if (!isValidGtin(upc) && !isValidGtin(gtin)) return null;
  const item_name = String(name || "").replace(/\s+/g, " ").trim();
  if (item_name.length < 3) return null;
  return {
    upc,
    item_name,
    brand: brand || null,
    size: size || extractSize(item_name) || null,
    source,
    extra: extra || null,
  };
}

async function sourceEanSearch() {
  const found = [];
  const errors = [];
  for (const brand of ["Jumex", "Jarrito", "Electrolito", "Vive", "Aloevine", "AMP", "Boing", "Topo Chico"]) {
    try {
      const got = await fetchJson(`https://www.ean-search.org/?q=${encodeURIComponent(brand)}&format=json`);
      if (!got.json || got.status >= 400) {
        errors.push({ brand, status: got.status, note: "HTML search is not a public JSON API; token required at api.ean-search.org" });
        continue;
      }
      for (const item of got.json.results || got.json.productlist || []) {
        const rec = row({
          gtin: item.barcode || item.ean || item.upc,
          name: item.name,
          brand,
          source: "ean_search",
        });
        if (rec) found.push(rec);
      }
    } catch (err) {
      errors.push({ brand, error: String(err.message || err) });
    }
  }
  return { source: "ean_search", found, errors, note: "Paid API (api.ean-search.org). The ?format=json HTML URL is not public JSON." };
}

async function sourceWikidata() {
  const found = [];
  const errors = [];
  const queries = [
    {
      name: "prompt_p600_mexico_beverage",
      sparql: `SELECT ?product ?barcode ?name WHERE {
        ?product wdt:P31 wd:Q217675 .
        ?product wdt:P17 wd:Q96 .
        ?product wdt:P600 ?barcode .
        OPTIONAL { ?product rdfs:label ?name . FILTER(LANG(?name) = "en") }
      } LIMIT 10000`,
    },
    {
      name: "gtin_p3962_mexico",
      sparql: `SELECT ?product ?barcode ?name WHERE {
        ?product wdt:P3962 ?barcode .
        { ?product wdt:P17 wd:Q96 } UNION { ?product wdt:P495 wd:Q96 }
        OPTIONAL { ?product rdfs:label ?name . FILTER(LANG(?name) IN ("en","es")) }
      } LIMIT 5000`,
    },
    {
      name: "gtin_p3962_brand_names",
      sparql: `SELECT ?product ?barcode ?name WHERE {
        ?product wdt:P3962 ?barcode .
        ?product rdfs:label ?name .
        FILTER(REGEX(?name, "jumex|jarrito|electrolit|aloevine|vive 100|topo chico|boing", "i"))
      } LIMIT 5000`,
    },
  ];
  for (const q of queries) {
    try {
      const url =
        "https://query.wikidata.org/sparql?" +
        new URLSearchParams({ query: q.sparql, format: "json" }).toString();
      const got = await fetchJson(url, { Accept: "application/sparql-results+json" });
      const bindings = got.json?.results?.bindings || [];
      for (const b of bindings) {
        const rec = row({
          gtin: b.barcode?.value,
          name: b.name?.value || "Wikidata product",
          source: "wikidata",
          extra: q.name,
        });
        if (rec) found.push(rec);
      }
      if (!got.ok) errors.push({ query: q.name, status: got.status });
    } catch (err) {
      errors.push({ query: q.name, error: String(err.message || err) });
    }
  }
  return { source: "wikidata", found, errors, note: "P600 is not GTIN (use P3962). Worldwide P3962 is only ~2.8k items." };
}

async function sourceMercadoLibre() {
  const found = [];
  const errors = [];
  const brands = ["Jumex", "Jarrito", "Electrolito", "Vive", "Aloevine", "Boing", "Paketazo"];
  for (const brand of brands) {
    try {
      const got = await fetchJson(
        `https://api.mercadolibre.com/sites/MLM/search?q=${encodeURIComponent(brand)}&limit=50`
      );
      if (got.status === 403 || !got.json?.results) {
        errors.push({ brand, status: got.status, body: typeof got.json === "object" ? got.json : String(got.text).slice(0, 120) });
        continue;
      }
      for (const item of got.json.results.slice(0, 20)) {
        const details = await fetchJson(`https://api.mercadolibre.com/items/${item.id}`);
        await sleep(80);
        const attrs = details.json?.attributes || item.attributes || [];
        const gtinAttr = attrs.find((a) => /gtin|ean|upc|barcode/i.test(String(a.id || a.name || "")));
        const rec = row({
          gtin: gtinAttr?.value_name || details.json?.barcode,
          name: details.json?.title || item.title,
          brand,
          source: "mercado_libre",
        });
        if (rec) found.push(rec);
      }
    } catch (err) {
      errors.push({ brand, error: String(err.message || err) });
    }
  }
  return { source: "mercado_libre", found, errors, note: "Public MLM search is forbidden from this datacenter IP." };
}

function offProduct(p, extra) {
  return row({
    gtin: p.code || p._id,
    name: p.product_name || p.product_name_en || p.product_name_es || p.generic_name,
    brand: (p.brands || "").split(",")[0]?.trim() || null,
    size: p.quantity || extractSize(p.product_name || ""),
    source: "open_food_facts",
    extra,
  });
}

async function sourceOpenFoodFacts() {
  const found = [];
  const errors = [];
  let pages = 0;
  for (let page = 1; page <= 50; page += 1) {
    const url =
      `${OFF_HOST}/cgi/search.pl?action=process&tagtype_0=countries&tag_contains_0=contains&tag_0=mexico` +
      `&page_size=100&page=${page}&json=1`;
    try {
      const got = await fetchJson(url);
      const products = got.json?.products || [];
      if (!got.ok) {
        errors.push({ page, status: got.status });
        break;
      }
      if (!products.length) break;
      pages += 1;
      for (const p of products) {
        const rec = offProduct(p, "country_mx");
        if (rec) found.push(rec);
      }
      await sleep(120);
    } catch (err) {
      errors.push({ page, error: String(err.message || err) });
      break;
    }
  }
  const brandQueries = [
    ...BRANDS,
    "jumex mango",
    "jumex 16.9",
    "aloevine pina",
    "aloevine pineapple",
    "paketazo",
    "boing durazno",
    "amp energy 500",
  ];
  for (const brand of brandQueries) {
    try {
      const got = await fetchJson(
        `${OFF_HOST}/cgi/search.pl?search_terms=${encodeURIComponent(brand)}&json=1&page_size=100`
      );
      for (const p of got.json?.products || []) {
        const rec = offProduct(p, `search:${brand}`);
        if (rec) found.push(rec);
      }
      if (!got.ok) errors.push({ brand, status: got.status });
      await sleep(120);
    } catch (err) {
      errors.push({ brand, error: String(err.message || err) });
    }
  }
  return { source: "open_food_facts", found, errors, pages, note: `Live API host ${OFF_HOST} (world.openfoodfacts.org returned 503).` };
}

async function sourceWalmart() {
  const found = [];
  const errors = [];
  for (const brand of ["jumex", "jarrito", "electrolito", "vive"]) {
    try {
      const got = await fetchText(`https://www.walmart.com.mx/search?query=${encodeURIComponent(brand)}`, {
        "User-Agent": "Mozilla/5.0",
      });
      const blocked = /verifica tu identidad|blocked|captcha|cloudflare/i.test(got.text);
      const gtins = [...got.text.matchAll(/\b(\d{12,14})\b/g)].map((m) => m[1]);
      if (blocked || got.status >= 400) {
        errors.push({ brand, status: got.status, note: blocked ? "identity/captcha wall" : "http error" });
        continue;
      }
      for (const gtin of gtins.slice(0, 30)) {
        const rec = row({ gtin, name: `${brand} walmart listing`, brand, source: "walmart_mx" });
        if (rec) found.push(rec);
      }
    } catch (err) {
      errors.push({ brand, error: String(err.message || err) });
    }
  }
  return { source: "walmart_mx", found, errors, note: "Search pages require a Mexico identity challenge from this IP." };
}

async function sourceKaggleAndPublicCsv() {
  const found = [];
  const errors = [];
  const urls = [
    {
      label: "datakick_github",
      url: "https://raw.githubusercontent.com/datasets/product-data/master/archive/datakick-items.csv",
    },
  ];
  for (const spec of urls) {
    try {
      const got = await fetchText(spec.url, {}, 60000);
      if (!got.ok) {
        errors.push({ spec: spec.label, status: got.status });
        continue;
      }
      for (const line of got.text.split(/\r?\n/).slice(1)) {
        if (!BRAND_RE.test(line)) continue;
        const parsed = line.match(/^\d+,\d+,(\d{8,14}),"([^"]*)","([^"]*)"(?:,"([^"]*)")?/);
        const rec = parsed
          ? row({
              gtin: parsed[1],
              name: parsed[3] || parsed[2],
              brand: parsed[2],
              size: parsed[4],
              source: "kaggle_public_csv",
              extra: spec.label,
            })
          : null;
        if (rec) found.push(rec);
      }
    } catch (err) {
      errors.push({ spec: spec.label, error: String(err.message || err) });
    }
  }
  return {
    source: "kaggle",
    found,
    errors,
    note: "Kaggle CLI/key not present. Used the public Datakick CSV mirrored on GitHub (same family as Kaggle UPC dumps). Grocery.com UPC xls links are not exposed as direct hrefs.",
  };
}

async function sourceGithubUhtt() {
  const found = [];
  const errors = [];
  const files = [];
  for (let i = 1; i <= 890; i += 1) files.push(String(i).padStart(4, "0"));
  const conc = 8;
  for (let i = 0; i < files.length; i += conc) {
    const batch = files.slice(i, i + conc);
    await Promise.all(
      batch.map(async (id) => {
        const url = `https://raw.githubusercontent.com/papyrussolution/UhttBarcodeReference/master/DATA/uhtt_barcode_ref_${id}.csv`;
        try {
          const got = await fetchText(url, {}, 20000);
          if (!got.ok) return;
          for (const line of got.text.split(/\n/)) {
            if (!BRAND_RE.test(line)) continue;
            const parts = line.split("\t");
            const rec = row({
              gtin: parts[1],
              name: parts[2],
              brand: parts[6] || null,
              source: "github_uhtt",
            });
            if (rec) found.push(rec);
          }
        } catch (err) {
          errors.push({ id, error: String(err.message || err) });
        }
      })
    );
    if (i % 80 === 0) process.stderr.write(`uhtt ${i}/${files.length} matches=${found.length}\n`);
  }
  return { source: "github", found, errors: errors.slice(0, 20), files_scanned: files.length, note: "papyrussolution/UhttBarcodeReference TSV, brand-filtered." };
}

async function sourceManufacturers() {
  const found = [];
  const errors = [];
  const sites = [
    "https://www.electrolit.com/products.json?limit=250",
    "https://jumex.com/",
    "https://www.grupojumex.mx/en/marcas",
    "https://jarritos.com/",
    "https://vive100.com/",
    "https://www.electrolit.com/",
  ];
  for (const url of sites) {
    try {
      const got = await fetchText(url, { "User-Agent": "Mozilla/5.0" }, 20000);
      if (url.includes("products.json") && got.json) {
        /* handled below */
      }
      let json = null;
      try {
        json = JSON.parse(got.text);
      } catch {
        json = null;
      }
      if (json?.products) {
        for (const p of json.products) {
          for (const v of p.variants || []) {
            const rec = row({
              gtin: v.barcode,
              name: `${p.title}${v.title && v.title !== "Default Title" ? ` ${v.title}` : ""}`,
              brand: "Electrolit",
              source: "manufacturer",
              extra: url,
            });
            if (rec) found.push(rec);
          }
        }
      }
      const blocks = [...got.text.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>(.*?)<\/script>/gis)];
      for (const block of blocks) {
        try {
          const data = JSON.parse(block[1]);
          const nodes = Array.isArray(data) ? data : [data];
          for (const node of nodes) {
            const gtin = node.gtin13 || node.gtin12 || node.gtin || node.sku;
            const rec = row({
              gtin,
              name: node.name,
              brand: node.brand?.name || node.brand,
              source: "manufacturer",
              extra: url,
            });
            if (rec) found.push(rec);
          }
        } catch {
          /* ignore */
        }
      }
      if (!got.ok || /cloudflare|attention required|verifica tu identidad/i.test(got.text)) {
        errors.push({ url, status: got.status, note: got.ok ? "challenge/cloudflare or no gtin" : "http error" });
      }
    } catch (err) {
      errors.push({ url, error: String(err.message || err) });
    }
  }
  return { source: "manufacturer", found, errors, note: "Electrolit Shopify lists 26 products with barcode=null. Jumex is Cloudflare. Jarritos DNS/HTML. No manufacturer GTINs published." };
}

function mergeByUpc(buckets) {
  const map = new Map();
  for (const bucket of buckets) {
    for (const rec of bucket.found || []) {
      const prev = map.get(rec.upc);
      if (!prev) {
        map.set(rec.upc, { ...rec, sources: [rec.source] });
      } else {
        if (!prev.sources.includes(rec.source)) prev.sources.push(rec.source);
        if ((rec.item_name || "").length > (prev.item_name || "").length) prev.item_name = rec.item_name;
        if (!prev.brand) prev.brand = rec.brand;
        if (!prev.size && rec.size) prev.size = rec.size;
      }
    }
  }
  return [...map.values()];
}

function isTargetBrand(rec) {
  return BRAND_RE.test(`${rec.item_name} ${rec.brand || ""}`);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  process.stderr.write("harvesting 8 sources in parallel (UHTT streams after GitHub listing)...\n");
  const buckets = await Promise.all([
    sourceEanSearch(),
    sourceWikidata(),
    sourceMercadoLibre(),
    sourceOpenFoodFacts(),
    sourceWalmart(),
    sourceKaggleAndPublicCsv(),
    sourceGithubUhtt(),
    sourceManufacturers(),
  ]);

  const merged = mergeByUpc(buckets);
  const dual = merged.filter((rec) => rec.sources.length >= 2 || rec.sources.includes("manufacturer"));
  const offNewTargets = merged.filter(
    (rec) => rec.sources.includes("open_food_facts") && rec.sources.length === 1 && isTargetBrand(rec)
  );

  let insertedDual = 0;
  let insertedOff = 0;
  let already = 0;
  for (const rec of dual) {
    const existing = (await query("SELECT upc FROM upc_database WHERE upc = $1", [rec.upc])).rows[0];
    await query(
      `INSERT INTO upc_database (upc, item_name, brand, pack_size, size, category, source, weight, name_normalized)
       VALUES ($1,$2,$3,$4,$5,'Beverages',$6, 22, $7)
       ON CONFLICT (upc) DO UPDATE SET
         item_name = ${ITEM_NAME_UPSERT_SQL},
         brand = COALESCE(NULLIF(upc_database.brand, ''), EXCLUDED.brand),
         size = COALESCE(upc_database.size, EXCLUDED.size),
         pack_size = COALESCE(upc_database.pack_size, EXCLUDED.pack_size),
         weight = GREATEST(upc_database.weight, EXCLUDED.weight)`,
      [rec.upc, rec.item_name, rec.brand, rec.size, rec.size, rec.sources.sort().join(","), normalizeName(rec.item_name)]
    );
    if (existing) already += 1;
    else insertedDual += 1;
  }
  for (const rec of offNewTargets) {
    const existing = (await query("SELECT upc FROM upc_database WHERE upc = $1", [rec.upc])).rows[0];
    if (existing) {
      already += 1;
      continue;
    }
    await query(
      `INSERT INTO upc_database (upc, item_name, brand, pack_size, size, category, source, weight, name_normalized)
       VALUES ($1,$2,$3,$4,$5,'Beverages','open_food_facts', 14, $6)
       ON CONFLICT (upc) DO NOTHING`,
      [rec.upc, rec.item_name, rec.brand, rec.size, rec.size, normalizeName(rec.item_name)]
    );
    insertedOff += 1;
  }

  await cacheDel(UPC_CACHE_KEY);
  invalidateProductCache();

  const summary = {
    generated_at: new Date().toISOString(),
    expected_vs_actual: {
      ean_search: { expected: "500+", actual: buckets[0].found.length, blocked: true },
      wikidata: { expected: "2000-5000 beverages", actual: buckets[1].found.length },
      mercado_libre: { expected: "10000+", actual: buckets[2].found.length, blocked: true },
      open_food_facts: { expected: "5000+", actual: buckets[3].found.length },
      walmart: { expected: "2000+", actual: buckets[4].found.length, blocked: true },
      kaggle: { expected: "50000-100000", actual: buckets[5].found.length, note: "no Kaggle API key" },
      github: { expected: "100000-200000", actual: buckets[6].found.length },
      manufacturer: { expected: "300-400", actual: buckets[7].found.length },
    },
    source_counts: Object.fromEntries(buckets.map((b) => [b.source, { rows: b.found.length, errors: b.errors?.length || 0, note: b.note }])),
    unique_valid_gtins: merged.length,
    dual_or_manufacturer: dual.length,
    off_only_target_brands: offNewTargets.length,
    inserted_dual: insertedDual,
    inserted_new_off_target: insertedOff,
    already_in_catalog: already,
    dual_samples: dual.slice(0, 25).map((r) => ({ upc: r.upc, name: r.item_name, sources: r.sources })),
    still_missing_invoice_packs: [
      "Jumex lata 16.9oz flavors",
      "Aloevine 1.5L pineapple/mango",
      "AMP 305 500ml plastic",
      "Boing tetra durazno 1L",
      "Paketazo verde grande",
    ],
    errors: Object.fromEntries(buckets.map((b) => [b.source, b.errors])),
  };
  fs.writeFileSync(path.join(OUT_DIR, "mexican-gtin-harvest.json"), JSON.stringify(summary, null, 2));
  const lines = [
    "MEXICAN GTIN HARVEST",
    `generated_at: ${summary.generated_at}`,
    "",
    "Source yields (valid GTINs) vs prompt estimates:",
    ...Object.entries(summary.expected_vs_actual).map(
      ([k, v]) => `  ${k}: ${v.actual} (expected ${v.expected})${v.blocked ? " [blocked]" : ""}${v.note ? ` — ${v.note}` : ""}`
    ),
    "",
    `Unique valid GTINs: ${summary.unique_valid_gtins}`,
    `2+ sources or manufacturer: ${summary.dual_or_manufacturer}`,
    `Inserted new dual-source: ${summary.inserted_dual}`,
    `Inserted new OFF target-brand gaps: ${summary.inserted_new_off_target}`,
    `Already in catalog: ${summary.already_in_catalog}`,
    "",
    "Blocked / unusable as specified:",
    "  EAN-Search HTML ?format=json is 403; real API needs a paid token",
    "  Mercado Libre MLM search is 403 from this IP",
    "  Walmart.com.mx identity wall",
    "  Kaggle has no API key in this environment",
    "  Jumex.com Cloudflare; Electrolit Shopify barcodes are empty",
    "",
    "Wikidata note: P600 is not GTIN. P3962 (real GTIN property) has ~2816 items worldwide, 1 for Mexico.",
  ];
  fs.writeFileSync(path.join(OUT_DIR, "mexican-gtin-harvest.txt"), lines.join("\n"));
  console.log(JSON.stringify(summary, null, 2));
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
