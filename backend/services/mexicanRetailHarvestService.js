/**
 * Resumable Mexican GTIN harvest: gaps first, then Mercado Libre, retailer
 * JSON-LD, and importer catalogs. Never overwrites user_correction / user_verified.
 */
import { isUsableClaudeApiKey, requireClaudeApiKey } from "../lib/claudeApiKey.js";
import { query } from "../lib/db.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { ITEM_NAME_UPSERT_SQL, NAME_NORMALIZED_UPSERT_SQL } from "../lib/catalogName.js";
import { UPC_CACHE_KEY } from "../lib/config.js";
import { cacheDel } from "./cacheService.js";
import { extractSize } from "./sizeExtractorService.js";
import { invalidateProductCache } from "./upcMatcher.js";
import { rememberNameAlias } from "./goUpcService.js";
import { rematchUnmatchedWithUpc } from "./gapFillerService.js";
import { gapKey } from "./gapWebSearchService.js";
import { runListingImagePass, shouldRunListingImagePass, listingImagePassEnabled } from "./listingImageHarvestService.js";
import { US_RETAILER_HOSTS, searchKrogerProducts } from "../lib/usRetailHarvest.js";
import {
  IMPORTER_CATALOGS,
  LIVE_CONFIDENCE_THRESHOLD,
  MLM_CSTORE_CATEGORIES,
  MLM_FOOD_CATEGORY,
  PROTECTED_CATALOG_SOURCES,
  RETAILER_HOSTS,
  SEED_BRANDS,
  extractPageProducts,
  extractRetailerProductUrls,
  extractTextFromOfficeZip,
  imageOcrCandidate,
  listingImageCatalogDescription,
  mapMercadoLibreHit,
  parseImporterCatalogText,
  pathAllowedByRobots,
  scoreHarvestHit,
  shouldWriteLive,
  uniqueSeedQueries,
  usableSeedName,
} from "../lib/mexicanRetailHarvest.js";

const JOB_NAME = "mexican_retail_harvest_v1";
const UA = process.env.MEXICAN_HARVEST_UA || "RelayEDI/1.0 (mexican-gtin-harvest; +https://www.relayedi.com)";

function logHarvest(message, extra = {}) {
  process.stderr.write(`${message} ${JSON.stringify(extra)}\n`);
}
const CACHE_TTL_MS = Number(process.env.MEXICAN_HARVEST_CACHE_MS || 12 * 60 * 60 * 1000);
const VISION_PROMPT = `Read the human-readable digits printed directly under the barcode (GTIN/EAN/UPC), not the bars.
Also copy the visible product name and size on the package.
Do not invent digits. Do not decode bars. If the printed digits are unreadable, return an empty list.
Return JSON only:
{"barcodes":[{"code":"7501013100990","visible_name":"Jumex Mango 500ml","visible_size":"500ml"}]}`;

function envMs(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

const lastCallAt = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function throttle(host, gapMs) {
  const gap = Number(gapMs) || 0;
  if (gap <= 0) {
    lastCallAt.set(host, Date.now());
    return;
  }
  const prev = lastCallAt.get(host) || 0;
  const wait = prev + gap - Date.now();
  if (wait > 0) await sleep(wait);
  lastCallAt.set(host, Date.now());
}

export async function loadHarvestCursor() {
  const row = (await query(`SELECT result FROM catalog_jobs WHERE name = $1`, [JOB_NAME])).rows[0];
  return row?.result && typeof row.result === "object" ? row.result : { queryIndex: 0 };
}

export async function saveHarvestCursor(result) {
  await query(
    `INSERT INTO catalog_jobs (name, last_run_at, result)
     VALUES ($1, NOW(), $2::jsonb)
     ON CONFLICT (name) DO UPDATE SET last_run_at = NOW(), result = EXCLUDED.result`,
    [JOB_NAME, JSON.stringify(result)]
  );
}

export async function harvestCachedGet(url, opts = {}) {
  return cachedGet(url, opts);
}

async function cachedGet(url, { fetchImpl, headers = {}, timeoutMs = 20000, gapMs = 0, host = "" } = {}) {
  const cacheKey = url.slice(0, 480);
  const cached = (
    await query(`SELECT status, body, fetched_at FROM harvest_http_cache WHERE cache_key = $1`, [cacheKey]).catch(
      () => ({ rows: [] })
    )
  ).rows[0];
  if (cached && cached.status >= 200 && cached.status < 400 && Date.now() - new Date(cached.fetched_at).getTime() < CACHE_TTL_MS) {
    return { ok: true, status: cached.status, text: cached.body, cached: true, url };
  }
  if (host) await throttle(host, gapMs);
  const fetchFn = fetchImpl || fetch;
  let status = 0;
  let text = "";
  try {
    const response = await fetchFn(url, {
      headers: { "User-Agent": UA, Accept: "application/json,text/html,*/*", ...headers },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
    status = response.status;
    text = typeof response.text === "function" ? await response.text() : "";
  } catch (err) {
    return { ok: false, status: 0, text: "", error: err.message, url };
  }
  if (status >= 200 && status < 400) {
    await query(
      `INSERT INTO harvest_http_cache (cache_key, url, status, body, fetched_at)
       VALUES ($1,$2,$3,$4, NOW())
       ON CONFLICT (cache_key) DO UPDATE SET status = EXCLUDED.status, body = EXCLUDED.body, fetched_at = NOW()`,
      [cacheKey, url, status, String(text || "").slice(0, 400000)]
    ).catch(() => {});
  }
  return { ok: status >= 200 && status < 400, status, text, url };
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function mentionsSeedBrand(name, brand) {
  const blob = `${name || ""} ${brand || ""}`.toLowerCase();
  return SEED_BRANDS.some((item) => blob.includes(String(item).toLowerCase()));
}

export async function collectSeedQueries({ limit = 80, gapsOnly = false } = {}) {
  const rows = [];
  const onlyGaps = gapsOnly || process.env.MEXICAN_HARVEST_GAPS_ONLY === "1";
  const gaps = (
    await query(
      `SELECT product_name, size_text, frequency
       FROM catalog_gaps
       WHERE status IS DISTINCT FROM 'resolved'
       ORDER BY frequency DESC NULLS LAST, updated_at DESC
       LIMIT 800`
    ).catch(() => ({ rows: [] }))
  ).rows;
  for (const gap of gaps) {
    if (usableSeedName(gap.product_name)) rows.push({ name: gap.product_name, size: gap.size_text, origin: "catalog_gaps" });
  }
  if (onlyGaps) return uniqueSeedQueries(rows).slice(0, Math.max(1, limit));

  const unmatched = (
    await query(
      `SELECT ii.item_name, ii.product_size
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       WHERE (ii.matched_upc IS NULL OR btrim(ii.matched_upc) = '')
         AND (
           lower(COALESCE(i.supplier_name, i.supplier, '')) LIKE '%mexico central%'
           OR lower(COALESCE(i.supplier_name, i.supplier, '')) LIKE '%ethnic%'
           OR lower(COALESCE(i.supplier_name, i.supplier, '')) LIKE '%mex%'
           OR i.matching_region ILIKE 'mexico%'
         )
       ORDER BY ii.id DESC
       LIMIT 800`
    ).catch(() => ({ rows: [] }))
  ).rows;
  for (const item of unmatched) {
    if (usableSeedName(item.item_name)) {
      rows.push({ name: item.item_name, size: item.product_size, origin: "unmatched_invoice" });
    }
  }

  for (const brand of SEED_BRANDS) {
    rows.push({ name: brand, size: null, origin: "seed_brand" });
  }

  const catalog750 = (
    await query(
      `SELECT DISTINCT ON (name_normalized) item_name, size, brand
       FROM upc_database
       WHERE upc LIKE '750%'
         AND COALESCE(validation_status, '') IS DISTINCT FROM 'rejected'
       ORDER BY name_normalized, weight DESC NULLS LAST
       LIMIT 20000`
    ).catch(() => ({ rows: [] }))
  ).rows;
  const branded = [];
  const rest = [];
  for (const row of catalog750) {
    if (!usableSeedName(row.item_name)) continue;
    const item = { name: row.item_name, size: row.size, origin: "catalog_750" };
    if (mentionsSeedBrand(row.item_name, row.brand)) branded.push(item);
    else rest.push(item);
  }
  rows.push(...branded, ...rest);

  return uniqueSeedQueries(rows).slice(0, Math.max(1, limit));
}

export async function searchMercadoLibre(queryName, { fetchImpl, itemLimit = 8, categories = MLM_CSTORE_CATEGORIES } = {}) {
  const hits = [];
  const errors = [];
  const mlGap = envMs("MEXICAN_HARVEST_ML_MS", 400);
  const cats = categories?.length ? categories : [MLM_FOOD_CATEGORY];
  for (const category of cats) {
    const url =
      `https://api.mercadolibre.com/sites/MLM/search?q=${encodeURIComponent(queryName)}` +
      `&category=${category}&limit=${Math.min(20, Math.max(1, itemLimit))}`;
    const got = await cachedGet(url, { fetchImpl, gapMs: mlGap, host: "api.mercadolibre.com" });
    const json = parseJson(got.text);
    if (!got.ok || !Array.isArray(json?.results)) {
      errors.push({ query: queryName, category, status: got.status, error: got.error || "ml_search_failed" });
      continue;
    }
    for (const item of json.results.slice(0, itemLimit)) {
      const detailUrl = `https://api.mercadolibre.com/items/${item.id}`;
      const detail = await cachedGet(detailUrl, { fetchImpl, gapMs: mlGap, host: "api.mercadolibre.com" });
      const body = parseJson(detail.text) || item;
      const mapped = mapMercadoLibreHit({ ...item, ...body, attributes: body.attributes || item.attributes }, queryName);
      if (mapped.skipped) {
        errors.push({ id: item.id, skipped: mapped.skipped });
        continue;
      }
      hits.push(mapped);
    }
    if (hits.length) break;
  }
  return { hits, errors };
}

function retailerGapMs() {
  return envMs("MEXICAN_HARVEST_RETAILER_MS", 2500);
}

async function robotsAllows(host, pathname, fetchImpl) {
  const robots = await cachedGet(`https://${host}/robots.txt`, {
    fetchImpl,
    gapMs: retailerGapMs(),
    host,
    timeoutMs: 10000,
  });
  if (!robots.ok) return { allowed: false, reason: `robots_${robots.status || "error"}` };
  return { allowed: pathAllowedByRobots(robots.text, pathname), reason: null };
}

function pushRetailerProducts(hits, html, source, queryName) {
  for (const product of extractPageProducts(html, source)) {
    hits.push({ ...product, query_name: queryName });
  }
}

export async function searchRetailerPages(queryName, { fetchImpl, hosts = RETAILER_HOSTS } = {}) {
  const hits = [];
  const errors = [];
  const gapMs = retailerGapMs();
  for (const retailer of hosts) {
    const url = retailer.search(queryName);
    let pathname = "/";
    try {
      pathname = new URL(url).pathname || "/";
    } catch {
      pathname = "/";
    }
    const robots = await robotsAllows(retailer.host, pathname, fetchImpl);
    if (!robots.allowed) {
      errors.push({ retailer: retailer.id, skipped: robots.reason || "robots_disallow" });
      continue;
    }
    const got = await cachedGet(url, { fetchImpl, gapMs, host: retailer.host, timeoutMs: 15000 });
    if (!got.ok) {
      errors.push({ retailer: retailer.id, status: got.status, error: got.error || "blocked" });
      continue;
    }
    if (/verifica tu identidad|captcha|cloudflare|access denied/i.test(got.text)) {
      errors.push({ retailer: retailer.id, skipped: "challenge_wall" });
      continue;
    }
    const source = String(retailer.id).includes("_us") || ["target", "kroger", "heb_us", "walmart_us"].includes(retailer.id)
      ? `retailer_us:${retailer.id}`
      : `retailer_mx:${retailer.id}`;
    pushRetailerProducts(hits, got.text, source, queryName);
    const productUrls = extractRetailerProductUrls(got.text, url, 3);
    for (const productUrl of productUrls) {
      let productPath = "/";
      try {
        productPath = new URL(productUrl).pathname || "/";
      } catch {
        continue;
      }
      const productRobots = await robotsAllows(retailer.host, productPath, fetchImpl);
      if (!productRobots.allowed) {
        errors.push({ retailer: retailer.id, skipped: productRobots.reason || "robots_disallow", url: productUrl });
        continue;
      }
      const page = await cachedGet(productUrl, { fetchImpl, gapMs, host: retailer.host, timeoutMs: 15000 });
      if (!page.ok) continue;
      if (/verifica tu identidad|captcha|cloudflare|access denied/i.test(page.text)) continue;
      pushRetailerProducts(hits, page.text, source, queryName);
    }
  }
  return { hits, errors };
}

async function catalogTextFromResponse(got, url) {
  const raw = got.text || "";
  const head = raw.slice(0, 8);
  if (head.startsWith("%PDF") || /\.pdf(\?|$)/i.test(url)) {
    try {
      const { extractPdfPageLines } = await import("./pdfTextService.js");
      const extracted = await extractPdfPageLines(Buffer.from(raw, "latin1"), { timeoutMs: 20000 });
      if (extracted?.text) return extracted.text;
    } catch {
      /* fall through */
    }
  }
  if (head.startsWith("PK") || /\.xlsx(\?|$)/i.test(url)) {
    const unzipped = extractTextFromOfficeZip(Buffer.from(raw, "latin1"));
    if (unzipped.trim()) return unzipped;
  }
  return raw;
}

export async function harvestImporterCatalogs({ fetchImpl, catalogs = IMPORTER_CATALOGS } = {}) {
  const hits = [];
  const errors = [];
  for (const catalog of catalogs) {
    if (!catalog.url) {
      errors.push({ importer: catalog.id, skipped: "no_url" });
      continue;
    }
    const got = await cachedGet(catalog.url, { fetchImpl, timeoutMs: 40000, gapMs: 1000, host: "importer" });
    if (!got.ok) {
      errors.push({ importer: catalog.id, status: got.status, error: got.error || "download_failed" });
      continue;
    }
    const text = await catalogTextFromResponse(got, catalog.url);
    const rows = parseImporterCatalogText(text, catalog.id);
    for (const row of rows) hits.push({ ...row, query_name: catalog.id });
  }
  return { hits, errors };
}

export async function upsertHarvestProduct(product, { queryName, confidence, sources }) {
  const existing = (await query(`SELECT upc, source FROM upc_database WHERE upc = $1`, [product.upc])).rows[0];
  if (existing && PROTECTED_CATALOG_SOURCES.includes(String(existing.source))) {
    return { skipped: "protected_source", upc: product.upc };
  }
  const size = product.size || extractSize(product.item_name);
  await query(
    `INSERT INTO upc_database (
       upc, item_name, brand, description, pack_size, size, category, source, image_url, weight, name_normalized, last_fetched_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, NOW())
     ON CONFLICT (upc) DO UPDATE SET
       item_name = CASE
         WHEN upc_database.source IN ('user_correction','user_verified') THEN upc_database.item_name
         ELSE ${ITEM_NAME_UPSERT_SQL}
       END,
       brand = CASE
         WHEN upc_database.source IN ('user_correction','user_verified') THEN upc_database.brand
         ELSE COALESCE(NULLIF(upc_database.brand, ''), EXCLUDED.brand)
       END,
       size = CASE
         WHEN upc_database.source IN ('user_correction','user_verified') THEN upc_database.size
         ELSE COALESCE(upc_database.size, EXCLUDED.size)
       END,
       pack_size = COALESCE(upc_database.pack_size, EXCLUDED.pack_size),
       image_url = COALESCE(upc_database.image_url, EXCLUDED.image_url),
       weight = GREATEST(upc_database.weight, EXCLUDED.weight),
       name_normalized = CASE
         WHEN upc_database.source IN ('user_correction','user_verified') THEN upc_database.name_normalized
         ELSE ${NAME_NORMALIZED_UPSERT_SQL}
       END,
       source = CASE
         WHEN upc_database.source IN ('user_correction','user_verified','seed') THEN upc_database.source
         ELSE upc_database.source
       END,
       last_fetched_at = NOW()`,
    [
      product.upc,
      product.item_name,
      product.brand || null,
      listingImageCatalogDescription(product, confidence) || sources?.join(",") || product.listing_url || product.source,
      size,
      size,
      "Grocery",
      product.source || "mercadolibre",
      product.image_url || null,
      sources?.length >= 2 ? 24 : 16,
      normalizeName(product.item_name),
    ]
  );
  if (queryName) await rememberNameAlias(queryName, product.upc, product.source || "mercadolibre").catch(() => {});
  await rememberNameAlias(product.item_name, product.upc, product.source || "mercadolibre").catch(() => {});
  return { upserted: true, upc: product.upc, confidence, existing: Boolean(existing) };
}

export async function persistHarvestDecodes(queryRow, image) {
  const codes = [...new Set((image?.log?.decoded_gtins || []).concat((image?.hits || []).map((hit) => hit.upc)).filter(Boolean))];
  for (const upc of codes) {
    const hit = (image?.hits || []).find((row) => row.upc === upc) || { upc, item_name: queryRow.name, source: "listing_image" };
    await query(
      `INSERT INTO harvest_decode_log (upc, item_name, brand, size, query_name, source, confirm_reason, image_url, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
      [
        upc,
        hit.item_name || queryRow.name,
        hit.brand || null,
        hit.size || queryRow.size || null,
        queryRow.query || queryRow.name,
        hit.source || "listing_image",
        hit.confirm_reason || null,
        hit.image_url || null,
        JSON.stringify({ hit, query: queryRow.query }),
      ]
    ).catch(() => {});
    await queueHarvestReview(hit, { ok: Boolean(hit.confirmed), reason: hit.confirm_reason || "decoded_for_review", confidence: hit.confirmed ? 0.8 : 0.4 }, queryRow);
  }
}

export async function queueHarvestReview(hit, scored, queryRow) {
  await query(
    `INSERT INTO mexican_gtin_review (upc, item_name, brand, size, source, query_name, confidence, reject_reason, payload, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,'pending')
     ON CONFLICT (upc, source, query_name) DO UPDATE SET
       confidence = EXCLUDED.confidence,
       reject_reason = EXCLUDED.reject_reason,
       payload = EXCLUDED.payload`,
    [
      hit.upc || "unknown",
      hit.item_name || queryRow.name,
      hit.brand || null,
      hit.size || queryRow.size || null,
      hit.source || "unknown",
      queryRow.query,
      scored.confidence || 0,
      scored.reason || "below_threshold",
      JSON.stringify({ hit, scored }),
    ]
  ).catch(() => {});
}

function mergeHits(rows) {
  const byUpc = new Map();
  for (const hit of rows) {
    if (!hit?.upc) continue;
    const prev = byUpc.get(hit.upc);
    if (!prev) {
      byUpc.set(hit.upc, { ...hit, sources: [hit.source] });
      continue;
    }
    if (!prev.sources.includes(hit.source)) prev.sources.push(hit.source);
    prev.size = prev.size || hit.size;
    prev.brand = prev.brand || hit.brand;
    prev.image_url = prev.image_url || hit.image_url;
    prev.listing_url = prev.listing_url || hit.listing_url;
  }
  return [...byUpc.values()];
}

export function parseHarvestVisionJson(text) {
  const raw = String(text || "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1].trim() : raw;
  const first = body.indexOf("{");
  const last = body.lastIndexOf("}");
  if (first === -1 || last === -1) return [];
  let parsed;
  try {
    parsed = JSON.parse(body.slice(first, last + 1));
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed?.barcodes) ? parsed.barcodes : Array.isArray(parsed) ? parsed : [];
  return rows.map((row) => ({
    code: row?.code || row?.upc || row?.gtin,
    visible_name: row?.visible_name || row?.near_text || row?.product_name || "",
    visible_size: row?.visible_size || row?.size || "",
  }));
}

async function visionLastResort(queryRow, { fetchImpl } = {}) {
  if (process.env.MEXICAN_HARVEST_VISION !== "1") return { hits: [], skipped: "disabled" };
  if (queryRow.origin !== "catalog_gaps" && queryRow.origin !== "unmatched_invoice") {
    return { hits: [], skipped: "not_gap" };
  }
  const apiKey = requireClaudeApiKey("Mexican harvest Vision");

  const files = (
    await query(
      `SELECT f.bytes, f.mime_type
       FROM invoice_items ii
       JOIN invoice_files f ON f.invoice_id = ii.invoice_id
       WHERE (ii.matched_upc IS NULL OR btrim(ii.matched_upc) = '')
         AND ii.item_name ILIKE $1
       ORDER BY ii.id DESC, f.page_number NULLS LAST
       LIMIT 2`,
      [queryRow.name]
    ).catch(() => ({ rows: [] }))
  ).rows.filter((row) => row.bytes);
  if (!files.length) return { hits: [], skipped: "no_invoice_image" };

  const hits = [];
  const fetchFn = fetchImpl || fetch;
  for (const file of files) {
    const bytes = Buffer.isBuffer(file.bytes) ? file.bytes : Buffer.from(file.bytes);
    const mediaType = String(file.mime_type || "image/jpeg").startsWith("image/") ? file.mime_type : "image/jpeg";
    let response;
    try {
      response = await fetchFn("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-6",
          max_tokens: 800,
          messages: [
            {
              role: "user",
              content: [
                { type: "image", source: { type: "base64", media_type: mediaType, data: bytes.toString("base64") } },
                { type: "text", text: VISION_PROMPT },
              ],
            },
          ],
        }),
      });
    } catch (err) {
      return { hits, skipped: err.message };
    }
    const json = parseJson(typeof response.text === "function" ? await response.text() : "");
    const text = (json?.content || []).filter((block) => block.type === "text").map((block) => block.text).join("\n");
    for (const row of parseHarvestVisionJson(text)) {
      const scored = imageOcrCandidate({
        code: row.code,
        visibleName: row.visible_name,
        visibleSize: row.visible_size,
        queryName: queryRow.name,
        querySize: queryRow.size,
      });
      if (scored.hit) hits.push(scored.hit);
    }
  }
  return { hits, skipped: hits.length ? null : "no_printed_digits" };
}

export async function harvestQuery(queryRow, { fetchImpl, itemLimit, skipRetailers = false } = {}) {
  const found = [];
  const errors = [];
  const ml = await searchMercadoLibre(queryRow.query, { fetchImpl, itemLimit });
  found.push(...ml.hits);
  errors.push(...ml.errors);
  const tryRetailers =
    !skipRetailers && (queryRow.origin === "catalog_gaps" || queryRow.origin === "unmatched_invoice");
  if (tryRetailers) {
    const retail = await searchRetailerPages(queryRow.query, { fetchImpl });
    found.push(...retail.hits);
    errors.push(...retail.errors);
    if (process.env.MEXICAN_HARVEST_SKIP_US !== "1") {
      const us = await searchRetailerPages(queryRow.query, { fetchImpl, hosts: US_RETAILER_HOSTS });
      found.push(...us.hits);
      errors.push(...us.errors);
      const kroger = await searchKrogerProducts(queryRow.query, { fetchImpl });
      found.push(...kroger.hits);
      errors.push(...kroger.errors);
    }
  }
  return { found: mergeHits(found), errors };
}

export async function applyHarvestHits(queryRow, hits, report) {
  let added = 0;
  let updated = 0;
  let review = 0;
  let rejected = 0;
  for (const hit of hits) {
    const scored = scoreHarvestHit({
      queryName: queryRow.name,
      querySize: queryRow.size,
      hit,
      sourceCount: hit.sources?.length || 1,
    });
    const reasonKey =
      scored.reason ||
      (shouldWriteLive(scored)
        ? "accepted"
        : hit.source === "listing_image" && !hit.confirmed
          ? "unconfirmed_single_image"
          : "below_threshold");
    report.reasons[reasonKey] = (report.reasons[reasonKey] || 0) + 1;
    if (!scored.ok) {
      rejected += 1;
      await queueHarvestReview(hit, scored, queryRow);
      continue;
    }
    if (!shouldWriteLive(scored)) {
      review += 1;
      await queueHarvestReview(
        hit,
        {
          ...scored,
          reason:
            scored.reason ||
            (hit.source === "listing_image" && !hit.confirmed ? "unconfirmed_single_image" : "below_threshold"),
        },
        queryRow
      );
      continue;
    }
    const written = await upsertHarvestProduct(hit, {
      queryName: queryRow.name,
      confidence: scored.confidence,
      sources: hit.sources,
    });
    if (written.skipped) {
      rejected += 1;
      report.reasons[written.skipped] = (report.reasons[written.skipped] || 0) + 1;
      continue;
    }
    if (written.existing) {
      updated += 1;
      report.updated += 1;
    } else {
      added += 1;
    }
    const src = hit.source || "unknown";
    report.bySource[src] = (report.bySource[src] || 0) + (written.existing ? 0 : 1);
    await rematchUnmatchedWithUpc(hit.upc, {
      method: "mexican_retail_harvest",
      note: `harvest:${src}`,
    }).catch(() => {});
    if (queryRow.origin === "catalog_gaps") {
      await query(
        `UPDATE catalog_gaps
         SET status = 'resolved', resolved_upc = $1, resolved_via = $2, updated_at = NOW()
         WHERE gap_key = $3 AND status IS DISTINCT FROM 'resolved'`,
        [hit.upc, src, gapKey(queryRow.name, queryRow.size)]
      ).catch(() => {});
    }
  }
  return { added, review, rejected, updated };
}

export async function runMexicanRetailHarvest(opts = {}) {
  const gapsOnly = opts.gapsOnly ?? process.env.MEXICAN_HARVEST_GAPS_ONLY === "1";
  const queryLimit = Number(
    opts.queryLimit || process.env.MEXICAN_HARVEST_QUERY_LIMIT || (gapsOnly ? 800 : 60)
  );
  const itemLimit = Number(opts.itemLimit || process.env.MEXICAN_HARVEST_ML_ITEMS || 8);
  const skipRetailers = opts.skipRetailers ?? process.env.MEXICAN_HARVEST_SKIP_RETAILERS === "1";
  const skipImporters = opts.skipImporters ?? process.env.MEXICAN_HARVEST_SKIP_IMPORTERS !== "0";
  const resetCursor = Boolean(opts.resetCursor);
  const fetchImpl = opts.fetchImpl;

  const queries = opts.queries || (await collectSeedQueries({
    limit: Number(opts.seedLimit || process.env.MEXICAN_HARVEST_SEED_LIMIT || (gapsOnly ? 800 : 2500)),
    gapsOnly,
  }));
  let cursor = resetCursor ? { queryIndex: 0 } : await loadHarvestCursor();
  if (!Number.isInteger(cursor.queryIndex) || cursor.queryIndex < 0) cursor.queryIndex = 0;

  const report = {
    started_at: new Date().toISOString(),
    query_count: queries.length,
    started_at_index: cursor.queryIndex,
    added: 0,
    updated: 0,
    review: 0,
    rejected: 0,
    processed: 0,
    bySource: {},
    reasons: {},
    errors: [],
    blocked_queries: [],
    still_missing: [],
    text_added: 0,
    image_added: 0,
    vision_key_source: isUsableClaudeApiKey() ? "CLAUDE_API_KEY" : "none",
    gaps_only: gapsOnly,
    listing_images: listingImagePassEnabled(),
    image_pass: {
      products: [],
      resolved: 0,
      review: 0,
      images_fetched: 0,
      decodes_attempted: 0,
      decodes_succeeded: 0,
      vision_attempted: 0,
    },
    threshold: LIVE_CONFIDENCE_THRESHOLD,
  };
  logHarvest("mexican harvest start", {
    query_count: queries.length,
    query_limit: queryLimit,
    started_at_index: cursor.queryIndex,
    gaps_only: gapsOnly,
    vision_key_source: report.vision_key_source,
    reset_cursor: resetCursor,
    listing_images: listingImagePassEnabled(),
  });

  if (!skipImporters && cursor.queryIndex === 0) {
    const imported = await harvestImporterCatalogs({ fetchImpl });
    report.errors.push(...imported.errors);
    for (const hit of mergeHits(imported.hits)) {
      const queryRow = {
        name: hit.item_name,
        size: hit.size,
        query: hit.item_name,
        origin: "importer",
      };
      const applied = await applyHarvestHits(queryRow, [hit], report);
      report.added += applied.added;
      report.review += applied.review;
      report.rejected += applied.rejected;
    }
  }

  const end = Math.min(queries.length, cursor.queryIndex + queryLimit);
  for (let i = cursor.queryIndex; i < end; i += 1) {
    const queryRow = queries[i];
    const { found, errors } = await harvestQuery(queryRow, {
      fetchImpl,
      itemLimit,
      skipRetailers,
    });
    report.errors.push(...errors.slice(0, 8));
    const applied = await applyHarvestHits(queryRow, found, report);
    report.added += applied.added;
    report.review += applied.review;
    report.rejected += applied.rejected;
    report.text_added += applied.added;
    report.processed += 1;

    if (applied.added === 0 && (applied.updated || 0) === 0 && shouldRunListingImagePass(queryRow)) {
      const image = await runListingImagePass(queryRow, { fetchImpl, get: cachedGet });
      report.errors.push(...(image.errors || []).slice(0, 6));
      report.image_pass.products.push(image.log);
      report.image_pass.images_fetched += image.log.images_fetched || 0;
      report.image_pass.decodes_attempted += image.log.decodes_attempted || 0;
      report.image_pass.decodes_succeeded += image.log.decodes_succeeded || 0;
      report.image_pass.vision_attempted += image.log.vision_attempted || 0;
      await persistHarvestDecodes(queryRow, image);
      const imgApplied = await applyHarvestHits(queryRow, image.hits, report);
      report.added += imgApplied.added;
      report.review += imgApplied.review;
      report.rejected += imgApplied.rejected;
      report.image_added += imgApplied.added;
      if ((imgApplied.added || 0) + (imgApplied.updated || 0) > 0) {
        report.image_pass.resolved += 1;
      } else if (imgApplied.review > 0) {
        report.image_pass.review += 1;
      }
      if ((imgApplied.added || 0) + (imgApplied.updated || 0) > 0) {
        /* resolved by image */
      } else if (!found.length) {
        const blocked = errors.some((err) => err.status === 403 || err.error === "ml_search_failed" || /challenge|robots_disallow/.test(String(err.skipped || "")));
        if (blocked && !(image.log.images_fetched > 0)) {
          report.blocked_queries.push(queryRow.query);
        } else {
          report.still_missing.push(queryRow.query);
        }
      }
    } else if (!found.length) {
      const blocked = errors.some((err) => err.status === 403 || err.error === "ml_search_failed" || /challenge|robots_disallow/.test(String(err.skipped || "")));
      if (blocked) {
        report.blocked_queries.push(queryRow.query);
      } else {
        report.still_missing.push(queryRow.query);
      }
    }
    cursor = {
      queryIndex: i + 1,
      last_query: queryRow.query,
      added: (cursor.added || 0) + applied.added,
    };
    logHarvest("mexican harvest query", {
      index: i + 1,
      of: queries.length,
      origin: queryRow.origin,
      query: queryRow.query,
      text_added: applied.added,
      image_added: report.image_added,
      images_fetched: report.image_pass.images_fetched,
      vision_attempted: report.image_pass.vision_attempted,
      decodes_succeeded: report.image_pass.decodes_succeeded,
    });
    await saveHarvestCursor({ ...cursor, report });
  }

  if (cursor.queryIndex >= queries.length) {
    cursor.done = true;
    cursor.queryIndex = 0;
    await saveHarvestCursor({ ...cursor, report, completed_at: new Date().toISOString() });
  }

  const leftoverGaps = (
    await query(
      `SELECT product_name, size_text
       FROM catalog_gaps
       WHERE status IS DISTINCT FROM 'resolved'
       ORDER BY frequency DESC NULLS LAST
       LIMIT 80`
    ).catch(() => ({ rows: [] }))
  ).rows;
  report.open_catalog_gaps = leftoverGaps.map((row) =>
    `${row.product_name}${row.size_text ? ` ${row.size_text}` : ""}`.trim()
  );

  await cacheDel(UPC_CACHE_KEY).catch(() => {});
  invalidateProductCache();
  report.finished_at = new Date().toISOString();
  report.next_query_index = cursor.queryIndex;
  report.done = Boolean(cursor.done);
  return report;
}
