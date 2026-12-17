/**
 * Fill empty size values for Mexican catalog rows by barcode lookup.
 *
 * Trusted sources (same GTIN): Open Food Facts product API, Go-UPC barcode API,
 * then Claude Vision on the OFF pack photo when JSON has no quantity.
 *
 * Does not invent volumes. Does not attach a second size to the same GTIN
 * (invoice "learning"). Does not scrape Google Shopping for a regex hit.
 * Does not overwrite item_name. Skips user_correction.
 */
import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { requireClaudeApiKey } from "../lib/claudeApiKey.js";
import { pool, query } from "../lib/db.js";
import { digitsOnly, isValidGtin, normalizeGtin } from "../lib/gtin.js";
import { extractSize } from "../services/sizeExtractorService.js";
import { invalidateProductCache } from "../services/upcMatcher.js";
import { cacheDel } from "../services/cacheService.js";
import { UPC_CACHE_KEY } from "../lib/config.js";
import { isGoUpcConfigured, mapGoUpcProduct } from "../services/goUpcService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = process.env.AUDIT_REPORT_DIR || path.join(__dirname, "../reports");
const OFF_HOST = process.env.OFF_HOST || "https://world.openfoodfacts.net";
const UA = "InvoiceOCR/1.0 (mexican-size-fill; local convenience catalog)";
const GO_UPC_BASE = process.env.GO_UPC_API_BASE || "https://go-upc.com/api/v1/code";
const VISION_MAX = Number(process.env.FILL_SIZE_VISION_MAX || 50);
const GO_UPC_MAX = Number(process.env.FILL_SIZE_GOUPC_MAX || 500);
const SKIP_OFF = process.env.FILL_SIZE_OFF === "0";
const GOUPC_ONLY = process.env.FILL_SIZE_GOUPC_ONLY === "1";
const EMPTY_PACK_ONLY = process.env.FILL_SIZE_EMPTY_PACK === "1";
const CLAUDE_MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-4-6";

const TARGET_WHERE = `
  source IS DISTINCT FROM 'user_correction'
  AND (size IS NULL OR btrim(size) = '')
  AND (
    brand ILIKE '%Jumex%'
    OR brand ILIKE '%Jarrito%'
    OR brand ILIKE '%Electrolito%'
    OR brand ILIKE '%Electrolit%'
    OR brand ILIKE '%Aloevine%'
    OR brand ILIKE '%Boing%'
    OR brand ILIKE '%Paketazo%'
    OR brand ILIKE '%Topo Chico%'
    OR lower(btrim(brand)) IN ('amp', 'amp energy', 'amp energy drink')
    OR lower(btrim(brand)) IN ('vive', 'vive+', 'vive +', 'vive 100', 'vive 100%')
    OR brand ILIKE 'Vive+%'
    OR brand ILIKE 'Vive 100%'
  )
`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function looksLikeVolume(value) {
  const m = String(value || "")
    .replace(/\s+/g, "")
    .match(/^(\d+(?:\.\d+)?)(oz|ml|l|gal)$/i);
  if (!m) return false;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (unit === "ml") return n >= 50 && n <= 4000;
  if (unit === "oz") return n >= 1 && n <= 128;
  if (unit === "l") return n >= 0.2 && n <= 4;
  if (unit === "gal") return n >= 0.5 && n <= 5;
  return false;
}

export function normalizeVolume(value) {
  if (!looksLikeVolume(value)) return null;
  const m = String(value).replace(/\s+/g, "").match(/^(\d+(?:\.\d+)?)(oz|ml|l|gal)$/i);
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  if (unit === "l" && n > 0 && n < 1) return `${Math.round(n * 1000)}ml`;
  if (unit === "ml" && n === 1000) return "1L";
  if (unit === "l") return `${n}L`;
  if (unit === "oz") return `${n}oz`;
  if (unit === "gal") return `${n}gal`;
  return `${n}${unit}`;
}

export function rewriteEuropeanVolume(raw) {
  return String(raw || "")
    .replace(/oz\s*case|case\s*oz/gi, "")
    .replace(/\b0,(\d+)\s*l\b/gi, (_, frac) => `0.${frac}L`)
    .replace(/\b(\d+),(\d+)\s*l\b/gi, "$1.$2L");
}

export function sizeFromText(...parts) {
  for (const part of parts) {
    if (!part) continue;
    const rewritten = rewriteEuropeanVolume(part);
    const size = normalizeVolume(extractSize(rewritten));
    if (size) return size;
  }
  return null;
}

function barcodeCandidates(upc) {
  const raw = String(upc || "").trim();
  const digits = digitsOnly(raw);
  const out = [];
  const add = (code) => {
    if (code && !out.includes(code)) out.push(code);
  };
  add(raw);
  add(digits);
  add(normalizeGtin(digits));
  if (digits.length === 12) add(`0${digits}`);
  if (digits.length === 13 && digits.startsWith("0")) add(digits.slice(1));
  return out.filter((code) => code.length >= 8 && code.length <= 14);
}

async function fetchJson(url, headers = {}, timeoutMs = 20000) {
  const response = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json", ...headers },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "follow",
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { ok: response.ok, status: response.status, json, text };
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await fn(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return out;
}

function sizeFromOff(product) {
  if (!product) return null;
  const qty =
    product.quantity ||
    (product.product_quantity && product.product_quantity_unit
      ? `${product.product_quantity} ${product.product_quantity_unit}`
      : product.product_quantity);
  return sizeFromText(
    qty,
    product.packaging_text,
    product.packaging,
    product.product_name,
    product.product_name_en,
    product.product_name_es,
    product.generic_name
  );
}

async function lookupOff(upc) {
  let lastStatus = null;
  let image = null;
  for (const code of barcodeCandidates(upc)) {
    const got = await fetchJson(`${OFF_HOST}/api/v0/product/${encodeURIComponent(code)}.json`);
    lastStatus = got.status;
    const product = got.json?.status === 1 ? got.json.product : null;
    if (!product) continue;
    image = product.image_front_url || product.image_url || image;
    const size = sizeFromOff(product);
    if (size) return { size, source: "open_food_facts", image, status: got.status, name: product.product_name };
    if (image) return { size: null, source: "open_food_facts", image, status: got.status, name: product.product_name };
  }
  return { size: null, source: "open_food_facts", image, status: lastStatus };
}

let goUpcSlot = 0;
async function throttleGoUpc() {
  const now = Date.now();
  const earliest = goUpcSlot;
  goUpcSlot = Math.max(now, earliest) + 550;
  if (earliest > now) await sleep(earliest - now);
}

async function lookupGoUpc(upc, itemName) {
  if (!isGoUpcConfigured()) return { size: null, source: "go_upc", note: "GO_UPC_API_KEY missing" };
  await throttleGoUpc();
  const code = normalizeGtin(upc) || digitsOnly(upc);
  const response = await fetch(`${GO_UPC_BASE}/${encodeURIComponent(code)}`, {
    headers: { Authorization: `Bearer ${process.env.GO_UPC_API_KEY}` },
    signal: AbortSignal.timeout(20000),
  });
  const text = await response.text();
  if (response.status === 404) {
    await query(
      `INSERT INTO go_upc_calls (code, query_name, cached, status, cost_cents) VALUES ($1,$2,false,'miss',2)`,
      [code, itemName]
    );
    return { size: null, source: "go_upc", status: 404 };
  }
  if (!response.ok) {
    await query(
      `INSERT INTO go_upc_calls (code, query_name, cached, status, cost_cents) VALUES ($1,$2,false,'error',0)`,
      [code, itemName]
    );
    return { size: null, source: "go_upc", status: response.status, error: text.slice(0, 120) };
  }
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  const mapped = mapGoUpcProduct(json, code);
  const product = json?.product || {};
  const specValues = Array.isArray(product.specs) ? product.specs.map((pair) => pair?.[1]).filter(Boolean) : [];
  const size = sizeFromText(
    product.size,
    mapped.pack_size,
    mapped.item_name,
    mapped.description,
    product.name,
    product.volume,
    product.weight,
    ...specValues
  );
  await query(
    `INSERT INTO go_upc_calls (code, query_name, cached, status, cost_cents) VALUES ($1,$2,false,'ok',2)`,
    [code, itemName]
  );
  return { size, source: "go_upc", status: 200, name: mapped.item_name, raw_size: product.size || mapped.pack_size || null };
}

async function lookupBarcodeLookup(upc) {
  const got = await fetchJson(`https://api.barcodelookup.com/v3/products?barcode=${encodeURIComponent(digitsOnly(upc))}`);
  return { size: null, source: "barcode_lookup", status: got.status, note: "Paid API; no key in this environment" };
}

async function lookupMercadoLibre(upc) {
  const code = digitsOnly(upc);
  const got = await fetchJson(
    `https://api.mercadolibre.com/products/search?status=active&site_id=MLM&product_identifier=${encodeURIComponent(code)}`
  );
  const results = got.json?.results || got.json?.products || [];
  const title = results[0]?.name || results[0]?.title || "";
  return {
    size: sizeFromText(title),
    source: "mercado_libre",
    status: got.status,
    name: title || null,
  };
}

async function visionSizeFromImage(imageUrl) {
  if (!imageUrl) return { size: null, note: "no image" };
  const apiKey = requireClaudeApiKey("fillMexicanSizes vision");
  const img = await fetch(imageUrl, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
  if (!img.ok) return { size: null, status: img.status };
  const buf = Buffer.from(await img.arrayBuffer());
  if (buf.length < 1000) return { size: null, note: "tiny image" };
  const mediaType = (img.headers.get("content-type") || "image/jpeg").split(";")[0];
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: 80,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: mediaType.startsWith("image/") ? mediaType : "image/jpeg",
                data: buf.toString("base64"),
              },
            },
            {
              type: "text",
              text: 'Read the net contents / volume printed on this beverage pack. Reply with JSON only: {"size":"16.9oz"} or {"size":null}. Use oz, ml, or L. If the volume is not clearly printed, return null. Do not guess.',
            },
          ],
        },
      ],
    }),
  });
  const payload = await response.json().catch(() => ({}));
  const text = (payload.content || [])
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
  let parsed = null;
  try {
    parsed = JSON.parse(text.replace(/```json|```/g, "").trim());
  } catch {
    parsed = null;
  }
  const size = sizeFromText(parsed?.size);
  return { size, source: "vision_image", status: response.status, raw: text.slice(0, 80) };
}

async function probeManufacturers() {
  const sites = [
    "https://www.jumex.com.mx",
    "https://www.jarritos.com",
    "https://www.electrolit.com",
    "https://vive100.com",
  ];
  const out = [];
  for (const url of sites) {
    try {
      const response = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000), redirect: "follow" });
      out.push({ url, status: response.status, final: response.url });
    } catch (err) {
      out.push({ url, error: String(err.message || err) });
    }
  }
  return out;
}

async function applySize(id, size) {
  await query(
    `UPDATE upc_database
     SET size = $1,
         pack_size = CASE WHEN pack_size IS NULL OR btrim(pack_size) = '' THEN $1 ELSE pack_size END,
         updated_at = now()
     WHERE id = $2 AND (size IS NULL OR btrim(size) = '')`,
    [size, id]
  );
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const generatedAt = new Date().toISOString();
  const packFilter = EMPTY_PACK_ONLY ? ` AND (pack_size IS NULL OR btrim(pack_size) = '')` : "";
  const { rows } = await query(
    `SELECT id, upc, item_name, brand, size, pack_size, image_url, source
     FROM upc_database
     WHERE ${TARGET_WHERE}${packFilter}
     ORDER BY upc, id`
  );
  process.stderr.write(`Filling sizes for ${rows.length} Mexican rows with empty size${GOUPC_ONLY ? " (Go-UPC only)" : ""}...\n`);

  const hits = [];
  const misses = [];
  const bySource = {};
  const images = new Map();
  const goUpcResults = [];

  if (!SKIP_OFF && !GOUPC_ONLY) {
    process.stderr.write("Strategy 1a: Open Food Facts product API...\n");
    const offResults = await mapLimit(rows, 6, async (row) => {
      try {
        const got = await lookupOff(row.upc);
        if (got.image) images.set(row.id, got.image);
        return { row, got };
      } catch (err) {
        return { row, got: { size: null, source: "open_food_facts", error: String(err.message || err) } };
      }
    });
    for (const { row, got } of offResults) {
      if (got.size) {
        await applySize(row.id, got.size);
        hits.push({ upc: row.upc, item_name: row.item_name, size: got.size, source: "open_food_facts" });
        bySource.open_food_facts = (bySource.open_food_facts || 0) + 1;
        process.stderr.write(`OFF ${row.upc} -> ${got.size}\n`);
      }
    }
  } else {
    process.stderr.write("Skipping Open Food Facts (Go-UPC barcode pass).\n");
  }

  const leftoverSql = `SELECT id, upc, item_name, brand, image_url FROM upc_database WHERE ${TARGET_WHERE}${packFilter} ORDER BY upc, id`;
  const afterOff = (await query(leftoverSql)).rows;

  process.stderr.write(`Strategy 1b: Go-UPC barcode API (${Math.min(afterOff.length, GO_UPC_MAX)} max)...\n`);
  let goupcTried = 0;
  for (const row of afterOff) {
    if (goupcTried >= GO_UPC_MAX) break;
    if (!isValidGtin(row.upc) && !isValidGtin(normalizeGtin(row.upc))) {
      misses.push({ upc: row.upc, item_name: row.item_name, reason: "invalid_gtin" });
      goUpcResults.push({ gtin: row.upc, item: row.item_name, status: "NOT_FOUND", error: "invalid_gtin" });
      continue;
    }
    goupcTried += 1;
    try {
      const already = await query(
        `SELECT size FROM upc_database WHERE upc = $1 AND size IS NOT NULL AND btrim(size) <> '' AND id <> $2 LIMIT 1`,
        [row.upc, row.id]
      );
      if (already.rows.length) {
        goUpcResults.push({
          gtin: row.upc,
          item: row.item_name,
          status: "SKIP_DUPLICATE",
          existing_size: already.rows[0].size,
        });
        continue;
      }
      const got = await lookupGoUpc(row.upc, row.item_name);
      if (got.size) {
        await applySize(row.id, got.size);
        hits.push({ upc: row.upc, item_name: row.item_name, size: got.size, source: "go_upc", looked_up_name: got.name });
        bySource.go_upc = (bySource.go_upc || 0) + 1;
        goUpcResults.push({ gtin: row.upc, item: row.item_name, size: got.size, status: "FILLED" });
        process.stderr.write(`Go-UPC ${row.upc} -> ${got.size} (${got.name || ""})\n`);
      } else if (got.raw_size) {
        goUpcResults.push({ gtin: row.upc, item: row.item_name, status: "BAD_PARSE", raw: got.raw_size });
      } else if (got.status === 404) {
        goUpcResults.push({ gtin: row.upc, item: row.item_name, status: "NOT_FOUND" });
      } else {
        goUpcResults.push({
          gtin: row.upc,
          item: row.item_name,
          status: got.error || got.status >= 400 ? "API_ERROR" : "NOT_FOUND",
          error: got.error || `HTTP ${got.status || "?"}`,
        });
      }
    } catch (err) {
      process.stderr.write(`Go-UPC error ${row.upc}: ${err.message}\n`);
      goUpcResults.push({ gtin: row.upc, item: row.item_name, status: "API_ERROR", error: err.message });
    }
  }

  const barcodeProbe = GOUPC_ONLY
    ? { source: "barcode_lookup", note: "skipped in Go-UPC-only pass" }
    : await lookupBarcodeLookup(rows[0]?.upc || "00000000").catch((err) => ({
        source: "barcode_lookup",
        error: String(err.message || err),
      }));
  const mlProbe = GOUPC_ONLY
    ? { source: "mercado_libre", note: "skipped in Go-UPC-only pass" }
    : afterOff[0]
      ? await lookupMercadoLibre(afterOff[0].upc).catch((err) => ({ source: "mercado_libre", error: String(err.message || err) }))
      : { source: "mercado_libre", note: "no leftover rows" };

  const afterPaid = (await query(leftoverSql)).rows;

  let visionTried = 0;
  if (VISION_MAX > 0 && !GOUPC_ONLY) {
    process.stderr.write(`Strategy 3: Claude Vision on OFF pack photos (max ${VISION_MAX})...\n`);
    for (const row of afterPaid) {
      if (visionTried >= VISION_MAX) break;
      const image = images.get(row.id) || row.image_url;
      if (!image) continue;
      visionTried += 1;
      try {
        const got = await visionSizeFromImage(image);
        if (got.size) {
          await applySize(row.id, got.size);
          hits.push({ upc: row.upc, item_name: row.item_name, size: got.size, source: "vision_image" });
          bySource.vision_image = (bySource.vision_image || 0) + 1;
          process.stderr.write(`Vision ${row.upc} -> ${got.size}\n`);
        }
      } catch (err) {
        process.stderr.write(`Vision error ${row.upc}: ${err.message}\n`);
      }
    }
  } else {
    process.stderr.write("Skipping Claude Vision.\n");
  }

  const manufacturers = GOUPC_ONLY ? [] : await probeManufacturers();
  const still = (await query(`SELECT id, upc, item_name, brand FROM upc_database WHERE ${TARGET_WHERE} ORDER BY brand, item_name`))
    .rows;
  const stillBothEmpty = (
    await query(
      `SELECT COUNT(*)::int AS n FROM upc_database WHERE ${TARGET_WHERE} AND (pack_size IS NULL OR btrim(pack_size) = '')`
    )
  ).rows[0].n;

  await cacheDel(UPC_CACHE_KEY);
  invalidateProductCache();

  const report = {
    generated_at: generatedAt,
    scanned: rows.length,
    filled: hits.length,
    still_missing: still.length,
    still_missing_empty_size_and_pack: stillBothEmpty,
    by_source: bySource,
    skipped: {
      google_shopping: "Not scraped. A page regex can pin the wrong pack size (16.9oz vs 11.3oz).",
      invoice_learning:
        "Refused. A GTIN is one SKU; inserting the same barcode at a second size would invent a false pack.",
      manufacturer_html: "Fetched home pages only. No GTIN on those pages, so sizes were not copied onto catalog rows.",
    },
    probes: {
      barcode_lookup: barcodeProbe,
      mercado_libre: { status: mlProbe.status, note: mlProbe.name || mlProbe.error || mlProbe.note },
      manufacturers,
      go_upc_calls: goupcTried,
      vision_calls: visionTried,
    },
    examples: hits.slice(0, 20),
    still_missing_examples: still.slice(0, 30).map((row) => ({ upc: row.upc, brand: row.brand, item_name: row.item_name })),
  };

  const jsonPath = path.join(OUT_DIR, "mexican-size-fill.json");
  const txtPath = path.join(OUT_DIR, "mexican-size-fill.txt");
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
  fs.writeFileSync(
    txtPath,
    [
      "MEXICAN SIZE FILL (barcode lookup)",
      `generated_at: ${generatedAt}`,
      `Scanned empty-size Mexican rows: ${rows.length}`,
      `Filled: ${hits.length}`,
      `Still missing empty size: ${still.length}`,
      `Still missing size and pack_size: ${stillBothEmpty}`,
      "",
      "By source:",
      ...Object.entries(bySource).map(([k, n]) => `  ${k}: ${n}`),
      "",
      "Not used:",
      `  Google Shopping scrape: ${report.skipped.google_shopping}`,
      `  Invoice GTIN clone: ${report.skipped.invoice_learning}`,
      `  Manufacturer HTML: ${report.skipped.manufacturer_html}`,
      "",
      `Go-UPC live calls: ${goupcTried} (barcode-only, $0.02 each)`,
      `Vision calls: ${visionTried}`,
      `Barcode Lookup probe: ${barcodeProbe.status || barcodeProbe.error}`,
      `Mercado Libre probe: ${mlProbe.status}`,
      "",
      "Manufacturer home pages:",
      ...manufacturers.map((m) => `  ${m.url} -> ${m.status || m.error}`),
      "",
      "Examples filled:",
      ...(hits.length ? hits.slice(0, 15).map((h) => `  ${h.upc} ${h.item_name} -> ${h.size} (${h.source})`) : ["  none"]),
      "",
      "Still missing (first 20):",
      ...still.slice(0, 20).map((row) => `  ${row.upc} ${row.brand} ${row.item_name}`),
      "",
    ].join("\n")
  );

  const filledGoUpc = goUpcResults.filter((row) => row.status === "FILLED").length;
  const failedGoUpc = goUpcResults.filter((row) => row.status !== "FILLED" && row.status !== "SKIP_DUPLICATE").length;
  const goUpcReport = {
    generated_at: generatedAt,
    filled: filledGoUpc,
    failed: failedGoUpc,
    skipped_duplicate: goUpcResults.filter((row) => row.status === "SKIP_DUPLICATE").length,
    total: goUpcResults.length,
    still_missing_empty_size: still.length,
    still_missing_empty_size_and_pack: stillBothEmpty,
    results: goUpcResults,
  };
  const goUpcPath = path.join(OUT_DIR, "go-upc-size-fill.json");
  fs.writeFileSync(goUpcPath, JSON.stringify(goUpcReport, null, 2));

  console.log(`Filled ${hits.length} / ${rows.length}; still missing ${still.length}`);
  console.log(`Go-UPC Fill Results: Filled ${filledGoUpc} Failed ${failedGoUpc} Total ${goUpcResults.length}`);
  console.log(`Wrote ${jsonPath}`);
  console.log(`Wrote ${txtPath}`);
  console.log(`Wrote ${goUpcPath}`);
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  main()
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
