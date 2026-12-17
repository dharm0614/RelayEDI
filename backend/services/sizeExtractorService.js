import { query } from "../lib/db.js";
import { expandInvoiceLine } from "../lib/invoiceLineNormalize.js";

let sizeConversions = [];

export function setSizeConversions(rows = []) {
  sizeConversions = Array.isArray(rows) ? rows : [];
}

export function getSizeConversions() {
  return sizeConversions;
}

const UNIT_CANON = {
  ounce: "oz",
  ounces: "oz",
  fluid: "oz",
  floz: "oz",
  oza: "oz",
  onz: "oz",
  oz: "oz",
  milliliter: "ml",
  milliliters: "ml",
  ml: "ml",
  liter: "L",
  liters: "L",
  litro: "L",
  litros: "L",
  lt: "L",
  lts: "L",
  l: "L",
  gal: "gal",
  gallon: "gal",
  gallons: "gal",
  g: "g",
  gr: "g",
  gram: "g",
  grams: "g",
  kg: "kg",
  kilogram: "kg",
  kilograms: "kg",
  lb: "lbs",
  lbs: "lbs",
  pound: "lbs",
  pounds: "lbs",
  cup: "cups",
  cups: "cups",
  tbsp: "tbsp",
  tablespoon: "tbsp",
  tablespoons: "tbsp",
  puff: "puffs",
  puffs: "puffs",
  percent: "percent",
  mgml: "mgml",
};

export function canonicalUnit(unit) {
  const raw = String(unit || "")
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, "");
  return UNIT_CANON[raw] || raw;
}

function normalizeUnit(amount, unit) {
  const size = String(amount);
  const canon = canonicalUnit(unit);
  if (canon === "oz") return `${size}oz`;
  if (canon === "ml") {
    if (Number(size) === 1000) return "1L";
    return `${size}ml`;
  }
  if (canon === "L") return `${size}L`;
  if (canon === "gal") return `${size}gal`;
  if (["g", "kg", "lbs", "cups", "tbsp", "puffs"].includes(canon)) return `${size}${canon}`;
  const raw = String(unit || "")
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, "");
  if (raw.includes("ounce") || raw.includes("fluid") || raw.includes("floz") || raw.startsWith("oz") || raw === "onz") return `${size}oz`;
  if (raw.includes("milliliter") || raw.startsWith("ml")) {
    if (Number(size) === 1000) return "1L";
    return `${size}ml`;
  }
  if (raw.includes("liter") || raw.startsWith("lt") || raw === "l") return `${size}L`;
  if (raw.includes("gal")) return `${size}gal`;
  if (raw === "gr" || raw.startsWith("gram")) return `${size}g`;
  return `${size}${raw}`;
}

const VOLUME_UNIT = String.raw`fl\.?\s*oz|ounces?|oza|onz|oz|milliliters?|ml|litros?|lts?|liters?|lt|l|kg|grams?|gr|g|lbs?|pounds?|cups?|tbsp|tablespoons?`;

export function parsePackAndSize(productName) {
  const raw = expandInvoiceLine(productName).trim();
  if (!raw) return null;
  if (/\bmedio\s+litro|\b1\/2\s*l(?:itros?)?\b/i.test(raw)) {
    const count = raw.match(/(\d+)\s*[xX×/]/);
    return {
      units_per_case: count ? Number(count[1]) : null,
      size: "500ml",
      pack_with_size: true,
    };
  }
  const pack = raw.match(
    new RegExp(String.raw`(\d+)\s*[xX×/]\s*(\d+\.?\d*)\s*(${VOLUME_UNIT})\b`, "i")
  );
  if (pack) {
    const amount = Number(pack[2]);
    const unit = pack[3];
    // OCR often labels Mexican 500ml bottles as "500 OZ" on a medio-litro line.
    if (/oz/i.test(unit) && amount >= 100 && amount <= 1500) {
      return {
        units_per_case: Number(pack[1]),
        size: amount === 1000 ? "1L" : `${amount}ml`,
        pack_with_size: true,
      };
    }
    return {
      units_per_case: Number(pack[1]),
      size: normalizeUnit(pack[2], pack[3]),
      pack_with_size: true,
    };
  }
  const bareMl = raw.match(/(\d+)\s*[xX×/]\s*(\d{3,4})\b(?!\s*[a-z])/i);
  if (bareMl) {
    const count = Number(bareMl[1]);
    const volume = Number(bareMl[2]);
    if (count >= 4 && count <= 48 && volume >= 250 && volume <= 1500) {
      return {
        units_per_case: count,
        size: volume === 1000 ? "1L" : `${volume}ml`,
        pack_with_size: true,
      };
    }
  }
  const caseOnly = raw.match(/\b(\d{1,2})\s*[xX×]\s*(\d{1,2})\b(?!\s*\.?\d)/);
  if (caseOnly) {
    const trays = Number(caseOnly[1]);
    const pack = Number(caseOnly[2]);
    if (trays >= 1 && trays <= 6 && pack >= 6 && pack <= 48) {
      return {
        units_per_case: trays === 1 ? pack : trays * pack,
        size: null,
        pack_with_size: false,
      };
    }
  }
  const pk = raw.match(/\b(\d{1,2})\s*pk\b/i);
  if (pk) {
    const pack = Number(pk[1]);
    if (pack >= 6 && pack <= 48) {
      return { units_per_case: pack, size: null, pack_with_size: false };
    }
  }
  return null;
}

export function extractSize(productName) {
  const raw = expandInvoiceLine(productName).trim();
  if (!raw) return null;
  const pack = parsePackAndSize(productName);
  if (pack?.size) return pack.size;

  // Mexico Central / CamScanner sheets often print 500ml and 600ml bottles as
  // "500 OZ" / "600 OZ" without a 24x pack prefix.
  const hugeOz = raw.match(/(\d{3,4}(?:\.\d+)?)\s*(?:fl\.?\s*)?oz\b/i);
  if (hugeOz) {
    const amount = Number(hugeOz[1]);
    if (amount >= 100 && amount <= 1500) {
      return amount === 1000 ? "1L" : `${amount}ml`;
    }
  }

  const patterns = [
    /(\d+\.?\d*)\s*(?:fluid\s*)?(fl\.?\s*oz|ounces?|oza|onz|oz)\b/i,
    /(\d+\.?\d*)\s*(milliliters?|ml)\b/i,
    /(\d+\.?\d*)\s*(litros?|lts?|liters?|lt|l)\b/i,
    /(\d+\.?\d*)\s*(gallons?|gal)\b/i,
    /(\d+\.?\d*)\s*(kilograms?|kg)\b/i,
    /(\d+\.?\d*)\s*(grams?|gr|g)\b/i,
    /(\d+\.?\d*)\s*(pounds?|lbs?)\b/i,
    /(\d+\.?\d*)\s*(cups?)\b/i,
    /(\d+\.?\d*)\s*(tbsp|tablespoons?)\b/i,
    /(\d+\.?\d*)\s*(puffs?)\b/i,
  ];
  for (const pattern of patterns) {
    const match = raw.match(pattern);
    if (match) return normalizeUnit(match[1], match[2]);
  }
  return null;
}

const STOP_WORDS = new Set([
  "lata",
  "latas",
  "can",
  "cans",
  "botella",
  "botellas",
  "bottle",
  "bottles",
  "nectar",
  "nectares",
  "the",
  "and",
  "con",
  "del",
  "de",
  "los",
  "las",
  "una",
  "uno",
  "pack",
  "case",
  "caja",
  "cajas",
  "plastic",
  "pet",
]);

const PACKAGING_ONLY = /^(latas?|cans?|botellas?|bottles?|litros?|lts?|carton|tetra)$/i;

export function searchTokens(productName) {
  return expandInvoiceLine(productName)
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token) && !/^\d+$/.test(token));
}

export function packagingHint(productName) {
  const raw = expandInvoiceLine(productName).toLowerCase();
  if (/\blatas?\b|\bcans?\b/.test(raw)) return "can";
  if (/\blitros?\b|\blts?\b|\b1\s*lts?\b|\b1\s*lt\b/.test(raw)) return "liter";
  if (/\bbotellas?\b|\bbottles?\b/.test(raw)) return "bottle";
  return null;
}

function scoreSizeForHint(size, hint) {
  if (!size) return 0;
  const s = String(size).toLowerCase();
  if (hint === "can") {
    if (/11\.?3oz|11\.5oz|12\.5oz|12oz|335ml|355ml/.test(s)) return 5;
    if (/oz|ml/.test(s) && !/^\d+l$/.test(s)) return 3;
  }
  if (hint === "liter" && /^(1l|1000ml)$/i.test(s)) return 5;
  if (hint === "bottle" && /(500ml|1l|20oz|16\.9oz|2l)/.test(s)) return 3;
  return 1;
}

export function displayProductName(name, size) {
  const product = String(name || "").trim();
  const resolved = size || extractSize(product);
  if (!resolved) return product || "";
  if (extractSize(product)) return product;
  return `${product} ${resolved}`.trim();
}

function sizeFromRow(row) {
  if (!row) return null;
  if (row.size) return normalizeSizeValue(row.size) || row.size;
  return extractSize(row.item_name || row.matched_name || "");
}

export function normalizeSizeValue(value) {
  const raw = String(value || "").trim();
  if (!raw || PACKAGING_ONLY.test(raw)) return null;
  return extractSize(raw) || extractSize(`size ${raw}`) || raw;
}

export function parseMeasuredSize(value) {
  const raw = String(normalizeSizeValue(value) || value || "")
    .toLowerCase()
    .replace(/\s+/g, "");
  const match = raw.match(/^(\d+(?:\.\d+)?)(oz|ml|l|gal|g|kg|lbs|cups|tbsp|puffs)$/);
  if (!match) return null;
  return { amount: Number(match[1]), unit: canonicalUnit(match[2]) };
}

function conversionRow(fromUnit, toUnit) {
  const from = canonicalUnit(fromUnit);
  const to = canonicalUnit(toUnit);
  const orgFirst = [...sizeConversions].sort((a, b) => Number(Boolean(b.organization_id)) - Number(Boolean(a.organization_id)));
  return (
    orgFirst.find((row) => canonicalUnit(row.from_unit) === from && canonicalUnit(row.to_unit) === to) ||
    null
  );
}

export function convertAmount(amount, fromUnit, toUnit) {
  const from = canonicalUnit(fromUnit);
  const to = canonicalUnit(toUnit);
  if (!from || !to || amount == null) return null;
  if (from === to) return Number(amount);
  const direct = conversionRow(from, to);
  if (direct) return Number(amount) * Number(direct.conversion_factor);
  const reverse = conversionRow(to, from);
  if (reverse && Number(reverse.conversion_factor)) return Number(amount) / Number(reverse.conversion_factor);
  return null;
}

export function conversionTolerance(fromUnit, toUnit, fallback = 5) {
  const row = conversionRow(fromUnit, toUnit) || conversionRow(toUnit, fromUnit);
  if (row?.tolerance_percent != null) return Number(row.tolerance_percent);
  return fallback;
}

/** Convert a normalized size like 16.9oz / 500ml / 1.5L to milliliters. */
export function sizeToMl(value) {
  const parsed = parseMeasuredSize(value);
  if (!parsed) return null;
  if (parsed.unit === "ml") return parsed.amount;
  if (parsed.unit === "L") return parsed.amount * 1000;
  if (parsed.unit === "oz") return parsed.amount * 29.5735;
  if (parsed.unit === "gal") return parsed.amount * 3785.41;
  if (parsed.unit === "puffs") return parsed.amount * (13 / 5000);
  const viaTable = convertAmount(parsed.amount, parsed.unit, "ml");
  return viaTable == null ? null : viaTable;
}

/** Convert a snack/bag size like 155g / 5.46oz to grams. */
export function sizeToGrams(value) {
  const parsed = parseMeasuredSize(value);
  if (!parsed) return null;
  if (parsed.unit === "g") return parsed.amount;
  if (parsed.unit === "kg") return parsed.amount * 1000;
  if (parsed.unit === "oz") return parsed.amount * 28.3495;
  if (parsed.unit === "lbs") return parsed.amount * 453.592;
  const viaTable = convertAmount(parsed.amount, parsed.unit, "g");
  return viaTable == null ? null : viaTable;
}

/**
 * Compare a printed invoice size to a catalog size.
 *  2 = same (or equivalent volume, e.g. 16.9oz ≈ 500ml)
 *  1 = close (e.g. 13oz vs 370ml / 12.5oz)
 *  0 = unknown (missing size)
 * -3 = conflicting (16.9oz vs 11.3oz)
 */
export function sizesCompatible(printed, catalog) {
  if (!printed || !catalog) return 0;
  const left = String(normalizeSizeValue(printed) || printed).toLowerCase();
  const right = String(normalizeSizeValue(catalog) || catalog).toLowerCase();
  if (left === right) return 2;
  const halfLiter = new Set(["500ml", "16.9oz", "16.09oz", "19oz"]);
  if (halfLiter.has(left.replace(/\s+/g, "")) && halfLiter.has(right.replace(/\s+/g, ""))) return 2;
  const bc5000 = new Set(["5000puffs", "13ml"]);
  if (bc5000.has(left.replace(/\s+/g, "")) && bc5000.has(right.replace(/\s+/g, ""))) return 2;
  const a = sizeToMl(printed);
  const b = sizeToMl(catalog);
  if (a != null && b != null) {
    const diff = Math.abs(a - b);
    const rel = diff / Math.max(a, b);
    if (diff <= 15 || rel <= 0.04) return 2;
    if (rel <= 0.045) return 1;
    return -3;
  }
  const gA = sizeToGrams(printed);
  const gB = sizeToGrams(catalog);
  if (gA != null && gB != null) {
    const diff = Math.abs(gA - gB);
    const rel = diff / Math.max(gA, gB);
    if (diff <= 8 || rel <= 0.05) return 2;
    if (rel <= 0.08) return 1;
    return -3;
  }
  const leftParts = parseMeasuredSize(printed);
  const rightParts = parseMeasuredSize(catalog);
  if (!leftParts || !rightParts) return 0;
  const converted = convertAmount(leftParts.amount, leftParts.unit, rightParts.unit);
  if (converted == null) return 0;
  const tol = conversionTolerance(leftParts.unit, rightParts.unit, 5) / 100;
  const rel = Math.abs(converted - rightParts.amount) / Math.max(Math.abs(converted), Math.abs(rightParts.amount), 1e-9);
  if (rel <= tol) return 2;
  return -3;
}

export async function lookupCatalogSize(matchedUpc, productName = "") {
  const upc = String(matchedUpc || "").replace(/\D/g, "");
  if (upc) {
    const { rows } = await query(
      `SELECT size, item_name
       FROM upc_database
       WHERE regexp_replace(upc, '[^0-9]', '', 'g') = $1
          OR right(regexp_replace(upc, '[^0-9]', '', 'g'), 12) = $2
       ORDER BY (NULLIF(size, '') IS NOT NULL) DESC, weight DESC NULLS LAST
       LIMIT 1`,
      [upc, upc.slice(-12)]
    );
    const fromUpc = sizeFromRow(rows[0]);
    if (fromUpc) return fromUpc;
  }

  const name = String(productName || "").trim();
  if (name.length < 3) return null;
  const exact = await query(
    `SELECT size, item_name
     FROM upc_database
     WHERE item_name ILIKE $1
        OR item_name ILIKE $1 || ' %'
     ORDER BY
       (NULLIF(size, '') IS NOT NULL) DESC,
       CASE WHEN lower(item_name) = lower($1) THEN 0 ELSE 1 END,
       weight DESC NULLS LAST
     LIMIT 1`,
    [name]
  );
  const exactSize = sizeFromRow(exact.rows[0]);
  if (exactSize) return exactSize;

  const tokens = searchTokens(name).slice(0, 4);
  if (tokens.length < 2) return sizeFromRow(exact.rows[0]);
  const clauses = tokens.map((_, i) => `item_name ILIKE $${i + 1}`).join(" AND ");
  const fuzzy = await query(
    `SELECT size, item_name
     FROM upc_database
     WHERE ${clauses}
     ORDER BY (NULLIF(size, '') IS NOT NULL) DESC, weight DESC NULLS LAST
     LIMIT 12`,
    tokens.map((token) => `%${token}%`)
  );
  const hint = packagingHint(name);
  const ranked = fuzzy.rows
    .map((row) => ({ row, score: scoreSizeForHint(sizeFromRow(row), hint) }))
    .sort((a, b) => b.score - a.score);
  if (ranked[0] && (ranked[0].score > 0 || sizeFromRow(ranked[0].row))) {
    return sizeFromRow(ranked[0].row);
  }

  if (hint && tokens[0]) {
    const brand = await query(
      `SELECT size, item_name
       FROM upc_database
       WHERE item_name ILIKE $1 AND (size IS NOT NULL AND size <> '')
       ORDER BY weight DESC NULLS LAST
       LIMIT 20`,
      [`%${tokens[0]}%`]
    );
    const brandRanked = brand.rows
      .map((row) => ({ row, score: scoreSizeForHint(sizeFromRow(row), hint) }))
      .sort((a, b) => b.score - a.score);
    if (brandRanked[0]?.score >= 3) return sizeFromRow(brandRanked[0].row);
  }
  return null;
}

export async function resolveProductSize({
  productName,
  extractedSize,
  matchedUpc,
  catalog,
  catalogName,
} = {}) {
  const fromName = extractSize(productName);
  const fromExtracted = normalizeSizeValue(extractedSize);
  if (fromName || fromExtracted) return fromName || fromExtracted;
  const fromCatalog = sizeFromRow(catalog) || extractSize(catalogName);
  const fromDb = await lookupCatalogSize(matchedUpc, productName).catch(() => null);
  return fromDb || fromCatalog || null;
}

export async function hydrateItemSizes(items = []) {
  for (const item of items) {
    const printed = extractSize(item.item_name || item.product_name);
    if (printed) {
      if (printed !== item.product_size) {
        item.product_size = printed;
        if (item.id) {
          await query("UPDATE invoice_items SET product_size = $1 WHERE id = $2", [printed, item.id]);
        }
      }
      continue;
    }
    if (item.product_size) continue;
    const size = await resolveProductSize({
      productName: item.item_name || item.product_name,
      extractedSize: item.size || item.product_size,
      matchedUpc: item.matched_upc || item.upc,
      catalog: item.match || item,
    }).catch(() => null);
    if (!size || size === item.product_size) continue;
    item.product_size = size;
    if (item.id) {
      await query("UPDATE invoice_items SET product_size = $1 WHERE id = $2", [size, item.id]);
    }
  }
  return items;
}
