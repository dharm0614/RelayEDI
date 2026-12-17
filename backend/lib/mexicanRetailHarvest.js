/**
 * Pure helpers for the Mexican retail GTIN harvest.
 * Does not invent barcodes. A hit needs a valid check digit and matching
 * brand/size before it can enter upc_database.
 */
import zlib from "zlib";
import { isValidGtin, normalizeGtin, digitsOnly } from "./gtin.js";
import { extractPrintedBarcode } from "./gtin.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { extractSize, sizesCompatible } from "../services/sizeExtractorService.js";
import { brandOverlaps, flavorsCompatible, isSectionHeader } from "../services/gapWebSearchService.js";
import { MEXICAN_CPG_BRANDS } from "./mexicanBarcodeHarvest.js";

export const PROTECTED_CATALOG_SOURCES = ["user_correction", "user_verified"];
export const LIVE_CONFIDENCE_THRESHOLD = Number(process.env.MEXICAN_HARVEST_MIN_CONFIDENCE || 0.75);

export const MLM_FOOD_CATEGORY = "MLM1403";
export const MLM_PERSONAL_CARE_CATEGORY = "MLM1246";
/** Alimentos y Bebidas covers bebidas, botanas, dulces, abarrotes, lácteos. */
export const MLM_CSTORE_CATEGORIES = [MLM_FOOD_CATEGORY, MLM_PERSONAL_CARE_CATEGORY];

export const RETAILER_HOSTS = [
  { id: "walmart_mx", host: "www.walmart.com.mx", search: (q) => `https://www.walmart.com.mx/search?q=${encodeURIComponent(q)}` },
  { id: "chedraui", host: "www.chedraui.com.mx", search: (q) => `https://www.chedraui.com.mx/search?_q=${encodeURIComponent(q)}` },
  { id: "soriana", host: "www.soriana.com", search: (q) => `https://www.soriana.com/buscar?q=${encodeURIComponent(q)}` },
  { id: "lacomer", host: "www.lacomer.com.mx", search: (q) => `https://www.lacomer.com.mx/lacomer/#search/${encodeURIComponent(q)}` },
  { id: "heb_mx", host: "www.heb.com.mx", search: (q) => `https://www.heb.com.mx/catalogsearch/result/?q=${encodeURIComponent(q)}` },
];

export const IMPORTER_CATALOGS = [
  { id: "vilore", url: process.env.VILORE_CATALOG_URL || "" },
  { id: "marquez_brothers", url: process.env.MARQUEZ_CATALOG_URL || "" },
  { id: "diaz_foods", url: process.env.DIAZ_FOODS_CATALOG_URL || "" },
  { id: "la_fe", url: process.env.LA_FE_CATALOG_URL || "" },
  { id: "mexilink", url: process.env.MEXILINK_CATALOG_URL || "" },
  { id: "el_guapo", url: process.env.EL_GUAPO_CATALOG_URL || "" },
];

function uniqueBrandNames(names) {
  const seen = new Set();
  const out = [];
  for (const name of names) {
    const trimmed = String(name || "").trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

export const SEED_BRANDS = uniqueBrandNames([
  ...MEXICAN_CPG_BRANDS,
  "Jumex",
  "Jarritos",
  "Boing",
  "Del Valle",
  "Electrolit",
  "Sidral Mundet",
  "Peñafiel",
  "Coca-Cola",
  "Coca-Cola de México",
  "Sabritas",
  "Barcel",
  "Gamesa",
  "Marinela",
  "Bimbo",
  "Ricolino",
  "De la Rosa",
  "Vero",
  "Lucas",
  "Pelón Pelo Rico",
  "Tajín",
  "La Costeña",
  "Herdez",
  "Valentina",
  "Búfalo",
  "Clamato",
  "Topo Chico",
  "Bonafont",
  "Ciel",
  "Sol",
  "Tecate",
  "Modelo",
  "Corona",
  "Dos Equis",
  "Pacífico",
  "Victoria",
]);

export function searchQueryForGap(name, size) {
  const cleaned = String(name || "")
    .replace(/\b\d+\s*[xX×/]\s*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return `${cleaned} ${size || extractSize(name) || ""}`.replace(/\s+/g, " ").trim();
}

export function gtinFromAttribute(attr) {
  if (!attr) return null;
  const blob = `${attr.id || ""} ${attr.name || ""} ${attr.value_name || ""} ${attr.value_id || ""}`;
  if (!/gtin|ean|upc|barcode/i.test(blob)) return null;
  const code = normalizeGtin(attr.value_name || attr.value_id);
  return looksLiveGtin(code) ? code : null;
}

export function looksLiveGtin(value) {
  const upc = normalizeGtin(value);
  return Boolean(upc && isValidGtin(upc) && upc.length >= 8);
}

export function gtinFromMercadoLibreItem(item) {
  const attrs = Array.isArray(item?.attributes) ? item.attributes : [];
  for (const attr of attrs) {
    const code = gtinFromAttribute(attr);
    if (code) return code;
  }
  const direct = normalizeGtin(item?.gtin || item?.ean || item?.upc || item?.barcode);
  return looksLiveGtin(direct) ? direct : null;
}

export function sizeFromMercadoLibreItem(item) {
  const attrs = Array.isArray(item?.attributes) ? item.attributes : [];
  for (const attr of attrs) {
    if (/net_?(weight|volume|content)|unit_volume|size/i.test(`${attr.id || ""} ${attr.name || ""}`)) {
      const size = extractSize(attr.value_name) || extractSize(`${attr.value_name || ""}`);
      if (size) return size;
    }
  }
  return extractSize(item?.title) || null;
}

export function brandFromMercadoLibreItem(item) {
  const attrs = Array.isArray(item?.attributes) ? item.attributes : [];
  const brand = attrs.find((attr) => String(attr.id || "").toUpperCase() === "BRAND");
  return String(brand?.value_name || "").trim() || null;
}

export function mapMercadoLibreHit(item, queryName) {
  const upc = gtinFromMercadoLibreItem(item);
  if (!upc) return { skipped: "no_gtin" };
  const title = String(item.title || "").replace(/\s+/g, " ").trim();
  if (title.length < 3) return { skipped: "no_name" };
  const picture = item.pictures?.[0]?.secure_url || item.pictures?.[0]?.url || item.thumbnail || null;
  return {
    upc,
    item_name: title.slice(0, 240),
    brand: brandFromMercadoLibreItem(item),
    size: sizeFromMercadoLibreItem(item),
    image_url: picture,
    model: attrsValue(item, "MODEL"),
    source: "mercadolibre",
    query_name: queryName,
    ml_id: item.id || null,
  };
}

function attrsValue(item, id) {
  const attrs = Array.isArray(item?.attributes) ? item.attributes : [];
  return attrs.find((attr) => String(attr.id || "").toUpperCase() === id)?.value_name || null;
}

export function extractJsonLdProducts(html) {
  const out = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  while ((match = re.exec(String(html || "")))) {
    try {
      const parsed = JSON.parse(match[1]);
      const nodes = Array.isArray(parsed) ? parsed : parsed?.["@graph"] ? parsed["@graph"] : [parsed];
      for (const node of nodes) {
        const types = [].concat(node?.["@type"] || []).map((t) => String(t).toLowerCase());
        if (!types.includes("product")) continue;
        const upc = normalizeGtin(node.gtin13 || node.gtin12 || node.gtin14 || node.gtin8 || node.gtin || node.sku);
        if (!looksLiveGtin(upc)) continue;
        const brand = typeof node.brand === "string" ? node.brand : node.brand?.name;
        out.push({
          upc,
          item_name: String(node.name || "").replace(/\s+/g, " ").trim().slice(0, 240),
          brand: brand || null,
          size: extractSize(node.name) || extractSize(node.size) || extractSize(node.weight) || null,
          image_url: Array.isArray(node.image) ? node.image[0] : node.image || null,
        });
      }
    } catch {
      /* ignore broken JSON-LD */
    }
  }
  return out.filter((row) => row.item_name);
}

export function extractEmbeddedProductGtins(html) {
  const out = [];
  const text = String(html || "");
  const re = /"(?:gtin13|gtin12|gtin14|gtin8|gtin|ean|upc)"\s*:\s*"(\d{8,14})"/gi;
  let match;
  while ((match = re.exec(text))) {
    const upc = normalizeGtin(match[1]);
    if (!looksLiveGtin(upc)) continue;
    const window = text.slice(Math.max(0, match.index - 500), match.index + 240);
    const nameMatch = window.match(/"(?:name|title|productName|product_name)"\s*:\s*"([^"\\]{3,180})"/i);
    const brandMatch = window.match(/"(?:brand|brandName|brand_name)"\s*:\s*"([^"\\]{2,80})"/i);
    const name = String(nameMatch?.[1] || "")
      .replace(/\\u002F/gi, "/")
      .replace(/\\"/g, '"')
      .replace(/\s+/g, " ")
      .trim();
    if (name.length < 3) continue;
    out.push({
      upc,
      item_name: name.slice(0, 240),
      brand: brandMatch?.[1] || null,
      size: extractSize(name) || extractSize(window) || null,
      image_url: null,
    });
  }
  return out;
}

export function extractPageProducts(html, source) {
  const byUpc = new Map();
  for (const row of [...extractJsonLdProducts(html), ...extractEmbeddedProductGtins(html)]) {
    if (!row?.upc || !row.item_name) continue;
    if (!byUpc.has(row.upc)) byUpc.set(row.upc, { ...row, source });
  }
  return [...byUpc.values()];
}

export function extractRetailerProductUrls(html, pageUrl, limit = 4) {
  const out = [];
  const seen = new Set();
  let base;
  try {
    base = new URL(pageUrl);
  } catch {
    return out;
  }
  const hrefRe = /href=["']([^"']+)["']/gi;
  let match;
  while ((match = hrefRe.exec(String(html || ""))) && out.length < limit) {
    let href = match[1].replace(/&amp;/g, "&");
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) continue;
    let resolved;
    try {
      resolved = new URL(href, base);
    } catch {
      continue;
    }
    if (resolved.hostname !== base.hostname) continue;
    const path = resolved.pathname.toLowerCase();
    if (/\/(search|buscar|cart|login|cuenta|help|ayuda|wishlist|browse)\b/.test(path)) continue;
    const looksProduct = /\/(ip|p|producto|productos|product|products|sku)\b/.test(path) || /\/\d{6,}(?:\/|$)/.test(path);
    if (!looksProduct) continue;
    const key = `${resolved.origin}${resolved.pathname}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(resolved.toString());
  }
  return out;
}

export function extractTextFromOfficeZip(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (buf.length < 30) return "";
  const chunks = [];
  let i = 0;
  while (i < buf.length - 30 && chunks.length < 80) {
    if (buf.readUInt32LE(i) !== 0x04034b50) {
      i += 1;
      continue;
    }
    const method = buf.readUInt16LE(i + 8);
    const compSize = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26);
    const extraLen = buf.readUInt16LE(i + 28);
    const name = buf.slice(i + 30, i + 30 + nameLen).toString("utf8");
    const dataStart = i + 30 + nameLen + extraLen;
    const data = buf.slice(dataStart, dataStart + compSize);
    if (/\.xml$/i.test(name) && data.length) {
      try {
        const out = method === 8 ? zlib.inflateRawSync(data) : data;
        chunks.push(out.toString("utf8"));
      } catch {
        /* skip a broken zip member */
      }
    }
    i = dataStart + Math.max(compSize, 1);
  }
  return chunks.join("\n");
}

export function imageOcrCandidate({ code, visibleName, visibleSize, queryName, querySize }) {
  const hit = {
    upc: normalizeGtin(code),
    item_name: String(visibleName || "")
      .replace(/\s+/g, " ")
      .trim(),
    brand: null,
    size: visibleSize || extractSize(visibleName) || null,
    source: "image_ocr",
  };
  if (!hit.item_name) return { ok: false, reason: "no_visible_name", confidence: 0, hit };
  const visibleCheck = harvestAgreesWithQuery(queryName, querySize, hit);
  if (!visibleCheck.ok) return { ...visibleCheck, confidence: 0, hit };
  return { ...scoreHarvestHit({ queryName, querySize, hit, sourceCount: 1 }), hit };
}

export function pathAllowedByRobots(robotsText, pathname, userAgent = "*") {
  const lines = String(robotsText || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter(Boolean);
  let active = false;
  const rules = [];
  for (const line of lines) {
    const ua = line.match(/^user-agent:\s*(.+)$/i);
    if (ua) {
      const name = ua[1].trim();
      active = name === "*" || name.toLowerCase() === String(userAgent).toLowerCase();
      continue;
    }
    if (!active) continue;
    const disallow = line.match(/^disallow:\s*(.*)$/i);
    if (disallow) rules.push({ allow: false, path: disallow[1].trim() || "/" });
    const allow = line.match(/^allow:\s*(.*)$/i);
    if (allow) rules.push({ allow: true, path: allow[1].trim() || "/" });
  }
  const path = pathname.startsWith("/") ? pathname : `/${pathname}`;
  let allowed = true;
  let best = -1;
  for (const rule of rules) {
    if (!rule.path) continue;
    if (path === rule.path || path.startsWith(rule.path)) {
      if (rule.path.length >= best) {
        best = rule.path.length;
        allowed = rule.allow;
      }
    }
  }
  return allowed;
}

export function parseImporterCatalogText(text, source = "importer") {
  const rows = [];
  const raw = String(text || "");
  for (const match of raw.matchAll(/\b(\d{8}|\d{12}|\d{13}|\d{14})\b/g)) {
    const upc = normalizeGtin(match[1]);
    if (!looksLiveGtin(upc)) continue;
    const start = Math.max(0, match.index - 80);
    const end = Math.min(raw.length, match.index + match[0].length + 40);
    const window = raw.slice(start, end).replace(/\s+/g, " ").trim();
    const name = window.replace(match[0], " ").replace(/\s+/g, " ").trim();
    if (name.length < 3) continue;
    rows.push({
      upc,
      item_name: name.slice(0, 240),
      brand: null,
      size: extractSize(name),
      source: source.startsWith("importer:") ? source : `importer:${source}`,
    });
  }
  const printed = extractPrintedBarcode(raw);
  if (printed && looksLiveGtin(printed) && !rows.some((row) => row.upc === printed)) {
    rows.push({
      upc: printed,
      item_name: raw.slice(0, 120).replace(/\s+/g, " ").trim(),
      brand: null,
      size: extractSize(raw),
      source: source.startsWith("importer:") ? source : `importer:${source}`,
    });
  }
  return rows;
}

export function harvestAgreesWithQuery(queryName, querySize, hit) {
  if (isSectionHeader(queryName, querySize)) return { ok: false, reason: "section_header" };
  if (!hit?.upc || !looksLiveGtin(hit.upc)) return { ok: false, reason: "invalid_gtin" };
  if (!brandOverlaps(queryName, hit.item_name, hit.brand)) return { ok: false, reason: "brand_mismatch" };
  const printedSize = querySize || extractSize(queryName);
  const catalogSize = hit.size || extractSize(hit.item_name);
  if (printedSize && catalogSize && sizesCompatible(printedSize, catalogSize) <= 0) {
    return { ok: false, reason: "size_mismatch", printedSize, catalogSize };
  }
  if (!flavorsCompatible(queryName, `${hit.item_name || ""} ${hit.brand || ""}`)) {
    return { ok: false, reason: "flavor_mismatch" };
  }
  return { ok: true, printedSize, catalogSize };
}

export function scoreHarvestHit({ queryName, querySize, hit, sourceCount = 1 }) {
  const check = harvestAgreesWithQuery(queryName, querySize, hit);
  if (!check.ok) return { ...check, confidence: 0 };
  let confidence = 0.55;
  if (String(hit.upc).startsWith("750")) confidence += 0.15;
  if (check.catalogSize && check.printedSize) confidence += 0.1;
  if (sourceCount >= 2) confidence += 0.2;
  if (hit.source === "mercadolibre") confidence += 0.05;
  if (String(hit.source || "").startsWith("retailer_mx:")) confidence += 0.05;
  if (String(hit.source || "").startsWith("retailer_us:")) confidence += 0.05;
  if (String(hit.source || "").startsWith("importer:")) confidence += 0.08;
  if (hit.source === "image_ocr") confidence -= 0.25;
  if (hit.source === "listing_image") {
    if (hit.confirmed) confidence += 0.2;
    else confidence -= 0.25;
  }
  return { ok: true, confidence: Number(Math.min(0.99, confidence).toFixed(3)), confirmed: Boolean(hit.confirmed), source: hit.source, ...check };
}

export function shouldWriteLive(scored) {
  if (!scored?.ok || scored.confidence < LIVE_CONFIDENCE_THRESHOLD) return false;
  if (scored.source === "listing_image" && !scored.confirmed) return false;
  return true;
}

export function listingImageCatalogDescription(product, confidence) {
  if (product?.source !== "listing_image") return null;
  return [
    "listing_image",
    product.listing_url || null,
    product.image_url || null,
    product.confirm_reason || null,
    Number.isFinite(Number(confidence)) ? `confidence=${Number(confidence).toFixed(3)}` : null,
  ]
    .filter(Boolean)
    .join(" | ");
}

export function usableSeedName(name) {
  const n = String(name || "").trim();
  if (n.length < 4) return false;
  if (/^[\d.,%\s/_-]+$/.test(n)) return false;
  const letters = (n.match(/[A-Za-zÁÉÍÓÚÑáéíóúñüÜ]/g) || []).length;
  return letters >= 3;
}

export function uniqueSeedQueries(rows) {
  const seen = new Set();
  const out = [];
  for (const row of rows || []) {
    const name = String(row.name || row.item_name || row.product_name || "").trim();
    if (!name || isSectionHeader(name, row.size || row.size_text)) continue;
    const size = row.size || row.size_text || extractSize(name) || "";
    const query = searchQueryForGap(name, size);
    const key = `${normalizeName(query)}|${normalizeName(size)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      name,
      size: size || null,
      query,
      origin: row.origin || "seed",
    });
  }
  return out;
}

export { normalizeGtin, digitsOnly, SEED_BRANDS as harvestBrands };
