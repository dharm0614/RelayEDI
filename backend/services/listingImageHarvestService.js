/**
 * After text harvest misses, decode GTINs from listing photos
 * (Mercado Libre, Amazon MX, MX retailers, eBay MX-brand, Open Food Facts).
 * Never Google Image search. Live write only with two-image agreement or a
 * text lookup confirmation (OFF / Go-UPC / catalog).
 */
import { requireClaudeApiKey } from "../lib/claudeApiKey.js";
import { brandOverlaps, enrichGtin, flavorsCompatible } from "./gapWebSearchService.js";
import { extractSize } from "./sizeExtractorService.js";
import { harvestAgreesWithQuery, MLM_CSTORE_CATEGORIES, RETAILER_HOSTS, extractRetailerProductUrls, pathAllowedByRobots } from "../lib/mexicanRetailHarvest.js";
import { decodeBarcodeFromBuffer } from "../lib/barcodeDecode.js";
import {
  LISTING_IMAGE_CAP,
  capListingImages,
  capListingImagesBySource,
  confirmIndependentImages,
  emptyImagePassLog,
  extractAmazonProductUrls,
  extractEbayItemUrls,
  extractGalleryImageUrls,
  listingImageReading,
  offProductImageUrls,
  offSearchQueries,
  picturesFromMercadoLibreItem,
  scoreListingImageHit,
} from "../lib/listingImageHarvest.js";

const IMAGE_RETAILERS = RETAILER_HOSTS.filter((row) => ["walmart_mx", "chedraui", "soriana"].includes(row.id));
const OFF_SEARCH = process.env.OFF_SEARCH_URL || "https://world.openfoodfacts.org/cgi/search.pl";
const UA = process.env.MEXICAN_HARVEST_UA || "RelayEDI/1.0 (mexican-gtin-harvest; +https://www.relayedi.com)";
const VISION_MAX = Number(process.env.MEXICAN_HARVEST_IMAGE_VISION_MAX || 4);
const VISION_PROMPT = `Read the 12 or 13 digits printed as human-readable text directly under the barcode, not the bars.
Also copy the product name and pack size visible on the package.
Do not invent digits. Do not guess. If the printed digits are unreadable, return an empty list.
Return JSON only:
{"barcodes":[{"code":"7501013100990","visible_name":"Jumex Mango 500ml","visible_size":"500ml"}]}`;

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function envMs(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export function listingImagePassEnabled() {
  if (process.env.MEXICAN_HARVEST_SKIP_IMAGES === "1") return false;
  return process.env.MEXICAN_HARVEST_LISTING_IMAGES === "1";
}

export function shouldRunListingImagePass(queryRow, { force = false } = {}) {
  if (!force && !listingImagePassEnabled()) return false;
  if (queryRow?.origin === "seed_brand" && !queryRow.size) return false;
  return ["catalog_gaps", "unmatched_invoice", "catalog_750"].includes(queryRow?.origin) || Boolean(queryRow?.size);
}

export function parseListingVisionJson(text) {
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

async function defaultGet(url, { fetchImpl, headers = {}, timeoutMs = 20000 } = {}) {
  const fetchFn = fetchImpl || fetch;
  try {
    const response = await fetchFn(url, {
      headers: { "User-Agent": UA, Accept: "application/json,text/html,image/*,*/*", ...headers },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
    const status = response.status;
    if (/image\//i.test(response.headers?.get?.("content-type") || "") || /\.(jpe?g|png|webp)(\?|$)/i.test(url)) {
      const buf = typeof response.arrayBuffer === "function" ? Buffer.from(await response.arrayBuffer()) : Buffer.from(await response.text(), "latin1");
      return { ok: status >= 200 && status < 400, status, buffer: buf, text: "", url };
    }
    const text = typeof response.text === "function" ? await response.text() : "";
    return { ok: status >= 200 && status < 400, status, text, url };
  } catch (err) {
    return { ok: false, status: 0, text: "", error: err.message, url };
  }
}

async function robotsOk(get, host, pathname, fetchImpl) {
  const robots = await get(`https://${host}/robots.txt`, { fetchImpl, timeoutMs: 8000 });
  if (!robots.ok) return false;
  return pathAllowedByRobots(robots.text || "", pathname);
}

export async function collectMercadoLibreListingImages(queryName, { get, fetchImpl, itemLimit = 6 } = {}) {
  const images = [];
  const errors = [];
  const fetchPage = get || defaultGet;
  for (const category of MLM_CSTORE_CATEGORIES) {
    const url =
      `https://api.mercadolibre.com/sites/MLM/search?q=${encodeURIComponent(queryName)}` +
      `&category=${category}&limit=${Math.min(12, Math.max(1, itemLimit))}`;
    const got = await fetchPage(url, { fetchImpl });
    const json = parseJson(got.text);
    if (!got.ok || !Array.isArray(json?.results)) {
      errors.push({ source: "mercadolibre", status: got.status, error: got.error || "ml_search_failed" });
      continue;
    }
    for (const item of json.results.slice(0, itemLimit)) {
      const detail = await fetchPage(`https://api.mercadolibre.com/items/${item.id}`, { fetchImpl });
      const body = parseJson(detail.text) || item;
      images.push(...picturesFromMercadoLibreItem({ ...item, ...body }));
    }
    if (images.length) break;
  }
  return { images, errors };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function collectOffListingImages(queryName, { get, fetchImpl } = {}) {
  const fetchPage = get || defaultGet;
  const images = [];
  const errors = [];
  const seenCodes = new Set();
  let detailsLeft = 5;
  for (const term of offSearchQueries(queryName)) {
    const url = `${OFF_SEARCH}?search_terms=${encodeURIComponent(term)}&search_simple=1&action=process&json=1&page_size=20`;
    let got = await fetchPage(url, { fetchImpl, headers: { Accept: "application/json" } });
    if (!got.ok && got.status === 503) {
      await sleep(1200);
      got = await fetchPage(url, { fetchImpl, headers: { Accept: "application/json" } });
    }
    const json = parseJson(got.text);
    if (!got.ok || !Array.isArray(json?.products)) {
      errors.push({ source: "open_food_facts", status: got.status, error: got.error || "off_search_failed", term });
      continue;
    }
    for (const product of json.products) {
      const title = String(product.product_name || product.product_name_en || product.brands || "").trim();
      if (!brandOverlaps(queryName, title, product.brands)) continue;
      if (!flavorsCompatible(queryName, `${title} ${product.brands || ""}`)) continue;
      const code = String(product.code || "").replace(/\D/g, "");
      if (code && seenCodes.has(code)) continue;
      if (code) seenCodes.add(code);
      let full = product;
      if (code && detailsLeft > 0) {
        detailsLeft -= 1;
        const detail = await fetchPage(`https://world.openfoodfacts.org/api/v2/product/${code}.json`, {
          fetchImpl,
          headers: { Accept: "application/json" },
        });
        const body = parseJson(detail.text);
        if (detail.ok && body?.product) full = { ...product, ...body.product, code: body.code || product.code };
      }
      const listingUrl = (full.code || product.code)
        ? `https://world.openfoodfacts.org/product/${full.code || product.code}`
        : "https://world.openfoodfacts.org";
      const listingTitle = String(full.product_name || full.product_name_en || title || full.brands || "").trim();
      for (const imageUrl of offProductImageUrls(full)) {
        images.push({
          url: imageUrl,
          listingUrl,
          listingTitle,
          listingSource: "open_food_facts",
        });
      }
    }
    if (images.length) break;
    await sleep(400);
  }
  return { images, errors };
}

async function collectHtmlGallery(queryName, { host, searchUrl, listingSource, get, fetchImpl, productUrlExtract }) {
  const images = [];
  const errors = [];
  const fetchPage = get || defaultGet;
  let pathname = "/";
  try {
    pathname = new URL(searchUrl).pathname || "/";
  } catch {
    pathname = "/";
  }
  if (!(await robotsOk(fetchPage, host, pathname, fetchImpl))) {
    errors.push({ source: listingSource, skipped: "robots_disallow" });
    return { images, errors };
  }
  const search = await fetchPage(searchUrl, { fetchImpl, timeoutMs: 15000 });
  if (!search.ok) {
    errors.push({ source: listingSource, status: search.status, error: search.error || "blocked" });
    return { images, errors };
  }
  if (/verifica tu identidad|captcha|just a moment|cloudflare|access denied/i.test(search.text || "")) {
    errors.push({ source: listingSource, skipped: "challenge_wall" });
    return { images, errors };
  }
  const productUrls = productUrlExtract
    ? productUrlExtract(search.text, searchUrl, queryName)
    : extractRetailerProductUrls(search.text, searchUrl, 3);
  const pages = productUrls.length ? productUrls : [];
  if (!pages.length) {
    errors.push({ source: listingSource, skipped: "no_product_listings" });
    return { images, errors };
  }
  for (const entry of pages.slice(0, 3)) {
    const productUrl = typeof entry === "string" ? entry : entry.url || entry.listingUrl;
    const title = typeof entry === "string" ? queryName : entry.title || entry.listingTitle || queryName;
    let productPath = "/";
    try {
      productPath = new URL(productUrl).pathname || "/";
    } catch {
      continue;
    }
    if (!(await robotsOk(fetchPage, host, productPath, fetchImpl))) continue;
    const page = await fetchPage(productUrl, { fetchImpl, timeoutMs: 15000 });
    if (!page.ok) continue;
    for (const url of extractGalleryImageUrls(page.text, productUrl, { limit: 6 })) {
      images.push({ url, listingUrl: productUrl, listingTitle: title, listingSource });
    }
  }
  return { images, errors };
}

export async function collectAmazonMxListingImages(queryName, { get, fetchImpl } = {}) {
  return collectHtmlGallery(queryName, {
    host: "www.amazon.com.mx",
    searchUrl: `https://www.amazon.com.mx/s?k=${encodeURIComponent(queryName)}`,
    listingSource: "amazon_mx",
    get,
    fetchImpl,
    productUrlExtract: (html, pageUrl) => extractAmazonProductUrls(html, pageUrl, { limit: 3 }),
  });
}

export async function collectEbayListingImages(queryName, { get, fetchImpl } = {}) {
  const images = [];
  const errors = [];
  for (const host of ["www.ebay.com.mx", "www.ebay.com"]) {
    const searchUrl = `https://${host}/sch/i.html?_nkw=${encodeURIComponent(queryName)}`;
    const got = await collectHtmlGallery(queryName, {
      host,
      searchUrl,
      listingSource: "ebay",
      get,
      fetchImpl,
      productUrlExtract: (html, pageUrl) => extractEbayItemUrls(html, pageUrl, queryName, { limit: 3 }).map((row) => row.url),
    });
    images.push(...got.images);
    errors.push(...got.errors);
    if (images.length) break;
  }
  return { images, errors };
}

export async function collectRetailerListingImages(queryName, { get, fetchImpl } = {}) {
  const images = [];
  const errors = [];
  for (const retailer of IMAGE_RETAILERS) {
    const got = await collectHtmlGallery(queryName, {
      host: retailer.host,
      searchUrl: retailer.search(queryName),
      listingSource: `retailer_mx:${retailer.id}`,
      get,
      fetchImpl,
    });
    images.push(...got.images);
    errors.push(...got.errors);
  }
  return { images, errors };
}

function enabledImageSite(name) {
  const raw = process.env.MEXICAN_HARVEST_IMAGE_SITES;
  if (!raw) return true;
  return raw
    .split(",")
    .map((part) => part.trim().toLowerCase())
    .includes(String(name).toLowerCase());
}

export async function collectListingImages(queryRow, deps = {}) {
  const queryName = queryRow.query || queryRow.name;
  const all = [];
  const errors = [];
  if (enabledImageSite("mercadolibre")) {
    const ml = await collectMercadoLibreListingImages(queryName, deps);
    all.push(...ml.images);
    errors.push(...ml.errors);
  }
  if (enabledImageSite("off") || enabledImageSite("open_food_facts")) {
    const off = await collectOffListingImages(queryName, deps);
    all.push(...off.images);
    errors.push(...off.errors);
  }
  if (enabledImageSite("amazon_mx") || enabledImageSite("amazon")) {
    const amazon = await collectAmazonMxListingImages(queryName, deps);
    all.push(...amazon.images);
    errors.push(...amazon.errors);
  }
  if (enabledImageSite("ebay")) {
    const ebay = await collectEbayListingImages(queryName, deps);
    all.push(...ebay.images);
    errors.push(...ebay.errors);
  }
  if (enabledImageSite("retailer") || enabledImageSite("retailers")) {
    const retail = await collectRetailerListingImages(queryName, deps);
    all.push(...retail.images);
    errors.push(...retail.errors);
  }
  return { images: capListingImagesBySource(all, deps.cap || LISTING_IMAGE_CAP), errors };
}

function acceptReading(queryRow, reading) {
  const check = harvestAgreesWithQuery(queryRow.name, queryRow.size, reading);
  if (!check.ok) return { ok: false, reason: check.reason, reading };
  return { ok: true, reading };
}

async function visionReadImage(buffer, mediaType, { fetchImpl } = {}) {
  const apiKey = requireClaudeApiKey("Listing image harvest");
  const fetchFn = fetchImpl || fetch;
  const response = await fetchFn("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-6",
      max_tokens: 600,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: mediaType || "image/jpeg",
                data: Buffer.from(buffer).toString("base64"),
              },
            },
            { type: "text", text: VISION_PROMPT },
          ],
        },
      ],
    }),
  });
  const json = parseJson(typeof response.text === "function" ? await response.text() : "");
  const text = (json?.content || []).filter((block) => block.type === "text").map((block) => block.text).join("\n");
  return { rows: parseListingVisionJson(text) };
}

export async function confirmWithTextLookup(hit, queryRow, { lookupGtin } = {}) {
  const lookup = lookupGtin || enrichGtin;
  const found = await lookup(hit.upc).catch(() => null);
  if (!found) return { ...hit, confirmed: false, confirm_reason: null };
  const check = harvestAgreesWithQuery(queryRow.name, queryRow.size, {
    upc: hit.upc,
    item_name: found.item_name,
    brand: found.brand,
    size: found.size || extractSize(found.item_name),
  });
  if (!check.ok) return { ...hit, confirmed: false, confirm_reason: null, lookup_reject: check.reason };
  return {
    ...hit,
    confirmed: true,
    confirm_reason: found.source || "text_lookup",
    item_name: hit.item_name || found.item_name,
    brand: hit.brand || found.brand,
    size: hit.size || found.size,
    sources: ["listing_image", found.source || "text_lookup"],
  };
}

export async function runListingImagePass(queryRow, deps = {}) {
  const log = emptyImagePassLog(queryRow.query || queryRow.name);
  const force = Boolean(deps.forceImages || deps.images);
  if (!shouldRunListingImagePass(queryRow, { force })) {
    log.skipped = force ? "not_eligible" : "listing_images_disabled";
    return { hits: [], errors: [], log };
  }
  const get = deps.get || defaultGet;
  const decode = deps.decodeBarcode || decodeBarcodeFromBuffer;
  const collected = Array.isArray(deps.images)
    ? { images: capListingImages(deps.images, deps.cap || LISTING_IMAGE_CAP), errors: [] }
    : await collectListingImages(queryRow, { ...deps, get });
  const images = collected.images;
  log.images_fetched = images.length;
  const readings = [];
  let visionLeft = VISION_MAX;

  for (const image of images) {
    const got = await (deps.fetchImage || defaultGet)(image.url, { fetchImpl: deps.fetchImpl, timeoutMs: 20000 });
    const buffer = got.buffer;
    if (!got.ok || !buffer?.length) {
      log.rejected.push({ image: image.url, reason: got.error || `fetch_${got.status || "failed"}` });
      continue;
    }
    const decoded = await decode(buffer);
    log.decodes_attempted += decoded.attempted || 1;
    log.decodes_succeeded += decoded.succeeded || 0;
    let used = false;
    for (const code of decoded.codes || []) {
      const reading = listingImageReading({
        upc: code.upc,
        listingTitle: image.listingTitle,
        listingUrl: image.listingUrl,
        imageUrl: image.url,
        method: "decode",
        listingSource: image.listingSource,
        visibleSize: extractSize(image.listingTitle),
      });
      const accepted = acceptReading(queryRow, reading);
      if (!accepted.ok) {
        log.rejected.push({ image: image.url, upc: reading.upc, reason: accepted.reason });
        continue;
      }
      readings.push(accepted.reading);
      used = true;
      if (accepted.reading?.upc && !log.decoded_gtins.includes(accepted.reading.upc)) {
        log.decoded_gtins.push(accepted.reading.upc);
      }
    }
    if (used) continue;
    if (visionLeft <= 0) {
      log.rejected.push({ image: image.url, reason: "decode_failed" });
      continue;
    }
    visionLeft -= 1;
    log.vision_attempted += 1;
    try {
      const vision = await (deps.visionRead || visionReadImage)(buffer, "image/jpeg", { fetchImpl: deps.fetchImpl });
      if (vision.skipped) {
        log.rejected.push({ image: image.url, reason: vision.skipped });
        continue;
      }
      let visionHit = false;
      for (const row of vision.rows || []) {
        const reading = listingImageReading({
          upc: row.code,
          visibleName: row.visible_name,
          visibleSize: row.visible_size,
          listingTitle: image.listingTitle,
          listingUrl: image.listingUrl,
          imageUrl: image.url,
          method: "vision",
          listingSource: image.listingSource,
        });
        const accepted = acceptReading(queryRow, reading);
        if (!accepted.ok) {
          log.rejected.push({ image: image.url, upc: reading.upc, reason: accepted.reason });
          continue;
        }
        readings.push(accepted.reading);
        visionHit = true;
        if (accepted.reading?.upc && !log.decoded_gtins.includes(accepted.reading.upc)) {
          log.decoded_gtins.push(accepted.reading.upc);
        }
      }
      if (!visionHit) log.rejected.push({ image: image.url, reason: "vision_no_digits" });
    } catch (err) {
      log.rejected.push({ image: image.url, reason: err.message || "vision_error" });
    }
  }

  const split = confirmIndependentImages(readings);
  const hits = [...split.confirmed];
  for (const row of split.unconfirmed) {
    const confirmed = await confirmWithTextLookup(row, queryRow, deps);
    if (confirmed.confirmed) hits.push(confirmed);
    else {
      hits.push(confirmed);
      log.rejected.push({ image: row.image_url, upc: row.upc, reason: confirmed.lookup_reject || "unconfirmed_single_image" });
    }
  }

  const live = hits.filter((hit) => scoreListingImageHit(queryRow.name, queryRow.size, hit).confirmed && hit.confirmed);
  log.resolved = live.length > 0;
  log.confirm_reason = live[0]?.confirm_reason || null;
  return { hits, errors: collected.errors, log };
}
