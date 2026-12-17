/**
 * Find published GTINs for unmatched invoice lines.
 * Does not invent barcodes. A hit must have a valid check digit, a compatible
 * pack size, matching product type and pack count, and overlapping brand/flavor
 * before it is stored in upc_database.
 */
import { query } from "../lib/db.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { digitsOnly, extractPrintedBarcode, isValidGtin, looksLikeBarcode, normalizeGtin } from "../lib/gtin.js";
import { BRAND_DETECT, FLAVOR_CANONICAL } from "../lib/productNormalize.js";
import { packCountsConflict, productTypeOf } from "../lib/productType.js";
import { extractSize, normalizeSizeValue, sizesCompatible } from "./sizeExtractorService.js";
import { isGoUpcConfigured, lookupCode, rememberNameAlias, upsertCatalogProduct } from "./goUpcService.js";

const UA = "InvoiceOCR/1.0 (gap-filler; convenience-store invoice matching)";
const OFF_SEARCH = process.env.OFF_SEARCH_URL || "https://world.openfoodfacts.org/cgi/search.pl";
const OFF_PRODUCT = process.env.OFF_PRODUCT_URL || "https://world.openfoodfacts.org/api/v2/product";
const DDG_HTML = process.env.DDG_HTML_URL || "https://html.duckduckgo.com/html/";

const HEADER_RE =
  /^(abarrotes|dulceria|dulceria|sodas?|bebidas|snacks?|botanas|cigarros?|cervec[ea]s?|lacteos|hielos?|category|departamento)$/i;

const STOP = new Set([
  "de",
  "del",
  "the",
  "and",
  "con",
  "sabor",
  "nectar",
  "jugo",
  "drink",
  "lata",
  "plastic",
  "botella",
  "bottle",
  "can",
  "pack",
  "case",
  "from",
  "concentrate",
  "flavored",
  "refreshing",
]);

export function isSectionHeader(name, size) {
  const n = normalizeName(name);
  if (!n) return true;
  if (HEADER_RE.test(n)) return true;
  if (extractSize(name) || (size && String(size).trim())) return false;
  return HEADER_RE.test(n);
}

export function productKey(name, size) {
  let text = String(name || "");
  text = text.replace(/\b\d+\s*[xX×/]\s*[\d.]+\s*(fl\.?\s*)?(oz|ml|lts?|lt|l)\b/gi, " ");
  const sizeText = size || extractSize(name);
  if (sizeText) {
    const folded = String(sizeText).replace(/[^a-z0-9]+/gi, "[^a-z0-9]*");
    text = text.replace(new RegExp(`\\b${folded}\\b`, "ig"), " ");
  }
  text = text.replace(/\b\d+[.,]\d+\s*(fl\.?\s*)?(oz|ml|lts?|lt|l)\b/gi, " ");
  return normalizeName(text);
}

export function sizeKey(name, size) {
  return normalizeSizeValue(size) || extractSize(name) || extractSize(`${name || ""} ${size || ""}`) || "";
}

export function gapKey(name, size) {
  return `${productKey(name, size)}|${sizeKey(name, size)}`;
}

export function searchQueryFor(productName, size) {
  const sizeText = size || extractSize(productName) || "";
  const cleaned = String(productName || "")
    .replace(/\b\d+\s*[xX×/]\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${cleaned} ${sizeText} UPC barcode`.replace(/\s+/g, " ").trim();
}

export function extractGtinsFromText(text) {
  const found = new Set();
  const raw = String(text || "");
  const printed = extractPrintedBarcode(raw);
  if (printed && isValidGtin(printed)) found.add(normalizeGtin(printed));
  for (const match of raw.matchAll(/\b(\d{8}|\d{12}|\d{13}|\d{14})\b/g)) {
    const code = normalizeGtin(match[1]);
    if (isValidGtin(code)) found.add(code);
  }
  for (const match of raw.matchAll(/\b(\d)[\s\-]+(\d{5})[\s\-]+(\d{5})[\s\-]+(\d)\b/g)) {
    const code = normalizeGtin(`${match[1]}${match[2]}${match[3]}${match[4]}`);
    if (isValidGtin(code)) found.add(code);
  }
  return [...found];
}

function flavorsIn(text) {
  const n = ` ${normalizeName(text)} `;
  const found = new Set();
  for (const [raw, canon] of Object.entries(FLAVOR_CANONICAL)) {
    if (raw.length < 3) continue;
    if (n.includes(` ${raw} `)) found.add(canon);
  }
  return found;
}

export function flavorsCompatible(invoiceName, catalogName) {
  const printed = flavorsIn(invoiceName);
  const catalog = flavorsIn(catalogName);
  if (!printed.size || !catalog.size) return true;
  for (const flavor of printed) {
    if (catalog.has(flavor)) return true;
  }
  return false;
}

export function detectedBrand(text) {
  const n = ` ${normalizeName(text)} `;
  for (const [brand, needles] of Object.entries(BRAND_DETECT)) {
    if (needles.some((needle) => n.includes(` ${needle} `) || n.includes(` ${needle.replace(/\s+/g, "")} `))) {
      return brand;
    }
  }
  if (/\bcoca[\s-]*cola\b|\bcoke\b/.test(n)) return "coca-cola";
  if (/\bpepsi(?:co)?\b/.test(n)) return "pepsico";
  return null;
}

export function brandOverlaps(invoiceName, catalogName, catalogBrand) {
  const invoiceBrand = detectedBrand(invoiceName);
  const catalogHay = `${catalogBrand || ""} ${catalogName || ""}`;
  const catalogBrandName = detectedBrand(catalogHay);
  if (invoiceBrand && catalogBrandName) return invoiceBrand === catalogBrandName;
  if (invoiceBrand) {
    const n = normalizeName(catalogHay);
    return n.includes(invoiceBrand.replace(/-/g, " ")) || n.includes(invoiceBrand.replace(/\s+/g, ""));
  }
  const tokens = normalizeName(invoiceName)
    .split(/\s+/)
    .filter((tok) => tok.length >= 4 && !STOP.has(tok) && !/^\d/.test(tok));
  const hay = normalizeName(catalogHay);
  return tokens.some((tok) => hay.includes(tok));
}

export function isUsablePackSize(size) {
  const text = String(size || "").trim();
  if (!text) return false;
  if (/\bcups?\b/i.test(text) && !/\d+(\.\d+)?\s*(fl\.?\s*)?(oz|ml|l\b|lt|lts|g\b|gr|kg)\b/i.test(text)) {
    return false;
  }
  return Boolean(normalizeSizeValue(text) || extractSize(text));
}

export function catalogSizeOf(product) {
  if (!product) return null;
  const candidates = [
    product.size,
    extractSize(product.item_name),
    extractSize(product.pack_size),
    extractSize(product.quantity),
    extractSize(product.description),
  ];
  for (const candidate of candidates) {
    const normalized = normalizeSizeValue(candidate) || extractSize(candidate);
    if (isUsablePackSize(normalized || candidate)) return normalized || candidate;
  }
  return null;
}

/** Stamp the invoice size onto a published GTIN that has no pack size yet. */
export function productWithPrintedSize(product, printedSize) {
  if (!product) return product;
  if (isUsablePackSize(catalogSizeOf(product))) return product;
  const size = printedSize || extractSize(product.item_name) || null;
  if (!isUsablePackSize(size)) return product;
  return { ...product, size, pack_size: product.pack_size || size };
}

export function verifyCandidate(itemName, size, product) {
  if (!product?.upc || !isValidGtin(product.upc)) {
    return { ok: false, reason: "invalid_gtin" };
  }
  const printedSize = size || extractSize(itemName);
  const stamped = productWithPrintedSize(product, printedSize);
  const catalogSize = catalogSizeOf(stamped);
  if (printedSize && !isUsablePackSize(catalogSize)) {
    return { ok: false, reason: "catalog_size_unknown", printedSize, catalogSize };
  }
  if (printedSize && catalogSize && sizesCompatible(printedSize, catalogSize) <= 0) {
    return { ok: false, reason: "size_mismatch", printedSize, catalogSize };
  }
  if (!brandOverlaps(itemName, stamped.item_name, stamped.brand)) {
    return { ok: false, reason: "brand_mismatch" };
  }
  const lineType = productTypeOf(itemName);
  const candidateType = productTypeOf(stamped);
  if (lineType && candidateType && lineType !== candidateType) {
    return { ok: false, reason: "product_type_mismatch", lineType, candidateType };
  }
  if (packCountsConflict(itemName, `${stamped.item_name || ""} ${stamped.pack_size || ""} ${stamped.description || ""}`)) {
    return { ok: false, reason: "pack_count_mismatch" };
  }
  const printedFlavors = flavorsIn(itemName);
  const catalogFlavors = flavorsIn(`${stamped.item_name || ""} ${stamped.description || ""}`);
  if (printedFlavors.size && !catalogFlavors.size) {
    return { ok: false, reason: "flavor_unknown" };
  }
  if (!flavorsCompatible(itemName, `${stamped.item_name || ""} ${stamped.description || ""}`)) {
    return { ok: false, reason: "flavor_mismatch" };
  }
  return { ok: true, printedSize, catalogSize, product: stamped };
}

async function fetchText(url, { method = "GET", body, headers } = {}) {
  const response = await fetch(url, {
    method,
    headers: { "User-Agent": UA, Accept: "text/html,application/json,*/*", ...headers },
    body,
    signal: AbortSignal.timeout(8000),
    redirect: "follow",
  });
  const text = await response.text();
  return { ok: response.ok, status: response.status, text, url: response.url };
}

function offQuantity(product) {
  const measured = `${product.product_quantity || ""} ${product.product_quantity_unit || ""}`.trim();
  if (isUsablePackSize(extractSize(measured) || measured)) return measured;
  if (isUsablePackSize(extractSize(product.quantity) || product.quantity)) return product.quantity;
  return product.quantity || measured || null;
}

export function mapOffProduct(product) {
  const code = normalizeGtin(product?.code || product?.barcode || product?._id);
  if (!looksLikeBarcode(code) || !isValidGtin(code)) return null;
  const name = String(product.product_name || product.product_name_en || product.generic_name || "").trim();
  if (!name) return null;
  const quantity = offQuantity(product);
  return {
    upc: code,
    item_name: name,
    brand: String(product.brands || "").split(",")[0].trim() || null,
    description: product.generic_name || null,
    pack_size: quantity,
    size: extractSize(name) || extractSize(quantity),
    quantity,
    category: "Beverages",
    source: "open_food_facts",
    weight: 18,
    name_normalized: normalizeName(name),
  };
}

export async function searchOpenFoodFacts(query, { fetchImpl = fetchText } = {}) {
  const url = `${OFF_SEARCH}?search_terms=${encodeURIComponent(query)}&search_simple=1&action=process&json=1&page_size=24`;
  try {
    const got = await fetchImpl(url, { headers: { Accept: "application/json" } });
    const json = JSON.parse(got.text);
    const products = Array.isArray(json?.products) ? json.products : [];
    return products.map(mapOffProduct).filter(Boolean);
  } catch {
    return [];
  }
}

export async function lookupOpenFoodFactsCode(code, { fetchImpl = fetchText } = {}) {
  const upc = normalizeGtin(code);
  if (!isValidGtin(upc)) return null;
  try {
    const got = await fetchImpl(`${OFF_PRODUCT}/${encodeURIComponent(upc)}.json`, {
      headers: { Accept: "application/json" },
    });
    const json = JSON.parse(got.text);
    if (json?.status !== 1 || !json.product) return null;
    return mapOffProduct({ ...json.product, code: json.code || json.product.code || upc });
  } catch {
    return null;
  }
}

export async function searchDuckDuckGo(query, { fetchImpl = fetchText } = {}) {
  const url = `${DDG_HTML}?q=${encodeURIComponent(query)}`;
  try {
    const got = await fetchImpl(url);
    const codes = extractGtinsFromText(got.text);
    const excerpt = String(got.text || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .slice(0, 4000);
    return { codes, excerpt, status: got.status };
  } catch (err) {
    return { codes: [], excerpt: "", error: String(err.message || err) };
  }
}

export async function catalogProductByUpc(upc) {
  const code = normalizeGtin(upc);
  const { rows } = await query(
    `SELECT upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized
     FROM upc_database
     WHERE upc = $1
        OR upc = lpad($1, 12, '0')
        OR upc = lpad($1, 13, '0')
        OR upc = lpad($1, 14, '0')
     ORDER BY weight DESC NULLS LAST
     LIMIT 1`,
    [code]
  );
  return rows[0] || null;
}

export async function enrichGtin(code, { fetchImpl = fetchText } = {}) {
  const existing = await catalogProductByUpc(code);
  if (existing) return existing;
  const off = await lookupOpenFoodFactsCode(code, { fetchImpl });
  if (off) return off;
  if (isGoUpcConfigured()) {
    try {
      const live = await lookupCode(code);
      if (live) return live;
    } catch {
      // Keep searching other sources; never invent a GTIN.
    }
  }
  const { lookupBarcodeChain } = await import("./barcodeLookupChain.js");
  const chained = await lookupBarcodeChain(code).catch(() => null);
  if (chained?.product) return chained.product;
  return null;
}

export async function persistAcceptedProduct(product, invoiceName, source = "web_search") {
  const stored = await upsertCatalogProduct({
    ...product,
    source: product.source || source,
    weight: Math.max(Number(product.weight) || 0, 22),
    size: catalogSizeOf(product) || null,
  });
  await rememberNameAlias(invoiceName, stored.upc, source);
  return stored;
}

export async function recordWebSearch({ gapId, queryText, source, excerpt, gtins, acceptedUpc }) {
  await query(
    `INSERT INTO gap_web_searches (gap_id, query, source, raw_excerpt, found_gtins, accepted_upc)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6)`,
    [gapId || null, queryText, source, excerpt || null, JSON.stringify(gtins || []), acceptedUpc || null]
  ).catch(() => {});
}

/**
 * Search public sources for a published GTIN that the matcher would accept
 * for this product name and printed size.
 */
export async function searchAndResolveGap({ itemName, size, gapId = null, fetchImpl = fetchText } = {}) {
  if (isSectionHeader(itemName, size)) {
    return { accepted: null, candidates: [], skipped: "section_header" };
  }
  const printedSize = size || extractSize(itemName);
  const queryText = searchQueryFor(itemName, printedSize);
  const altSize = printedSize && /16\.9\s*oz/i.test(printedSize) ? "500ml" : printedSize && /500\s*ml/i.test(printedSize) ? "16.9oz" : null;
  const queries = [queryText];
  if (altSize) queries.push(searchQueryFor(itemName.replace(/16\.9\s*oz|500\s*ml/gi, "").trim(), altSize));

  const seen = new Set();
  const candidates = [];
  let accepted = null;

  for (const q of queries) {
    const offHits = await searchOpenFoodFacts(q.replace(/\s+UPC barcode$/i, ""), { fetchImpl });
    await recordWebSearch({
      gapId,
      queryText: q,
      source: "open_food_facts",
      excerpt: offHits.map((row) => `${row.upc} ${row.item_name}`).join(" | ").slice(0, 2000),
      gtins: offHits.map((row) => row.upc),
    });
    for (const product of offHits) {
      if (seen.has(product.upc)) continue;
      seen.add(product.upc);
      const check = verifyCandidate(itemName, printedSize, product);
      candidates.push({
        upc: product.upc,
        item_name: product.item_name,
        size: catalogSizeOf(product),
        source: "open_food_facts",
        verified: check.ok,
        reason: check.ok ? null : check.reason,
      });
      if (check.ok && !accepted) {
        accepted = await persistAcceptedProduct(check.product || product, itemName, "web_search");
      }
    }

    if (accepted) break;

    const ddg = await searchDuckDuckGo(q, { fetchImpl });
    await recordWebSearch({
      gapId,
      queryText: q,
      source: "duckduckgo",
      excerpt: ddg.excerpt,
      gtins: ddg.codes,
    });
    for (const code of ddg.codes || []) {
      if (seen.has(code)) continue;
      seen.add(code);
      const product = await enrichGtin(code, { fetchImpl });
      if (!product) {
        candidates.push({
          upc: code,
          item_name: null,
          size: null,
          source: "duckduckgo",
          verified: false,
          reason: "unknown_product",
        });
        continue;
      }
      const check = verifyCandidate(itemName, printedSize, product);
      candidates.push({
        upc: product.upc,
        item_name: product.item_name,
        size: catalogSizeOf(product),
        source: product.source || "duckduckgo",
        verified: check.ok,
        reason: check.ok ? null : check.reason,
      });
      if (check.ok && !accepted) {
        accepted = await persistAcceptedProduct(check.product || product, itemName, "web_search");
      }
    }
    if (accepted) break;
  }

  if (accepted) {
    await recordWebSearch({
      gapId,
      queryText,
      source: "accepted",
      excerpt: accepted.item_name,
      gtins: [accepted.upc],
      acceptedUpc: accepted.upc,
    });
  }

  const publicCandidates = candidates
    .filter((row) => row.verified || row.reason === "flavor_unknown")
    .slice(0, 5);
  return { accepted, candidates: publicCandidates.length ? publicCandidates : candidates.filter((row) => row.reason !== "size_mismatch").slice(0, 5), query: queryText };
}

export { digitsOnly };
