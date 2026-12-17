/**
 * Catalog row validation and deterministic cleanup.
 * Never invents GTINs. Never silently truncates. Named sizes (grande, jumbo)
 * are mapped only when a numeric pack is printed on the same row, otherwise rejected.
 */

import { isValidGtin, normalizeGtin } from "./gtin.js";
import {
  canonicalFlavor,
  flavorsFromText,
  isCanonicalFlavor,
  primaryFlavorFrom,
  unrecognizedFlavorToken,
} from "./flavorCanonical.js";
import { extractSize, normalizeSizeValue, parseMeasuredSize, canonicalUnit } from "../services/sizeExtractorService.js";

export const REQUIRED_UNITS = new Set(["ml", "oz", "g", "ct", "L", "kg", "lbs", "puffs"]);

const NAMED_SIZES = /^(grande|jumbo|pequeno|pequeño|chico|small|large|medium|mediano|mini)$/i;
const CUPS_RE = /^(\d+(?:\.\d+)?)\s*cups?$/i;
const COUNT_RE = /^(\d+(?:\.\d+)?)\s*(ct|count|pzas?|pcs?|pk)$/i;

const CUP_ML = 236.588;

/** Brand+product named sizes published on pack art. Unconfirmed maps stay rejected. */
export const NAMED_SIZE_MAP = [
  {
    test: (p) => /paketaxo|paketazo/i.test(`${p.brand} ${p.item_name}`) && /botanero|verde/i.test(`${p.brand} ${p.item_name}`),
    size: "64g",
    review: true,
    note: "Paketaxo Botanero grande typical bag is 64g; confirm before treating as source of truth",
  },
];

function fold(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function textBlob(product) {
  return `${product?.item_name || ""} ${product?.pack_size || ""} ${product?.description || ""} ${product?.size || ""}`;
}

export function parseCountSize(value) {
  const raw = String(value || "").trim();
  const match = raw.match(COUNT_RE);
  if (!match) return null;
  return { amount: Number(match[1]), unit: "ct", formatted: `${Number(match[1])}ct` };
}

export function measuredFrom(value) {
  const parsed = parseMeasuredSize(value);
  if (parsed && REQUIRED_UNITS.has(parsed.unit === "cups" ? "ml" : parsed.unit)) {
    if (parsed.unit === "cups") return null;
    return { amount: parsed.amount, unit: parsed.unit, formatted: normalizeSizeValue(value) || `${parsed.amount}${parsed.unit}` };
  }
  const count = parseCountSize(value);
  if (count) return count;
  const extracted = extractSize(value);
  if (!extracted) return null;
  const again = parseMeasuredSize(extracted);
  if (again && again.unit !== "cups") {
    return { amount: again.amount, unit: again.unit, formatted: extracted };
  }
  const extractedCount = parseCountSize(extracted);
  return extractedCount;
}

function cupsToMl(amount) {
  const ml = Math.round(Number(amount) * CUP_ML * 10) / 10;
  return { amount: ml, unit: "ml", formatted: `${ml}ml`, from: "cups" };
}

export function resolveSize(product) {
  const warnings = [];
  const errors = [];
  const fromField = measuredFrom(product?.size);
  if (fromField) return { size: fromField, warnings, errors, action: "ok" };

  const fromName = measuredFrom(product?.item_name);
  if (fromName) {
    return { size: fromName, warnings, errors, action: "filled_from_name" };
  }
  const fromPack = measuredFrom(product?.pack_size);
  if (fromPack) {
    return { size: fromPack, warnings, errors, action: "filled_from_pack_size" };
  }

  const rawSize = String(product?.size || "").trim();
  const cups = rawSize.match(CUPS_RE) || String(product?.pack_size || "").trim().match(CUPS_RE);
  if (cups) {
    const amount = Number(cups[1]);
    if (amount >= 2) {
      const converted = cupsToMl(amount);
      warnings.push({
        type: "garbage_size",
        field: "size",
        message: `Converted ${cups[0]} serving/pack to ${converted.formatted}. Confirm this is the printed pack, not a serving.`,
      });
      return { size: converted, warnings, errors, action: "converted_cups" };
    }
    errors.push({
      type: "garbage_size",
      field: "size",
      message: `${cups[0]} looks like a serving size, not a pack. Cleared. Add a numeric ml/oz/g/ct pack size.`,
    });
    return { size: null, warnings, errors, action: "rejected_cups" };
  }

  if (rawSize && NAMED_SIZES.test(rawSize)) {
    const mapped = NAMED_SIZE_MAP.find((row) => row.test(product));
    if (mapped) {
      const size = measuredFrom(mapped.size);
      warnings.push({
        type: "garbage_size",
        field: "size",
        message: `Mapped named size "${rawSize}" to ${mapped.size}. ${mapped.note || "Review before matching invoices."}`,
      });
      return { size, warnings, errors, action: "mapped_named_size" };
    }
    errors.push({
      type: "garbage_size",
      field: "size",
      message: `Named size "${rawSize}" has no published ml/oz/g mapping for this product. Rejected.`,
    });
    return { size: null, warnings, errors, action: "rejected_named_size" };
  }

  if (rawSize && !/\d/.test(rawSize)) {
    errors.push({
      type: "garbage_size",
      field: "size",
      message: `Size "${rawSize}" is not numeric and has no unit.`,
    });
    return { size: null, warnings, errors, action: "rejected_non_numeric" };
  }

  if (rawSize && !measuredFrom(rawSize) && !extractSize(`size ${rawSize}`)) {
    errors.push({
      type: "garbage_size",
      field: "size",
      message: `Size "${rawSize}" is missing a unit (ml, oz, g, ct).`,
    });
    return { size: null, warnings, errors, action: "rejected_missing_unit" };
  }

  if (!rawSize) {
    errors.push({ type: "null_field", field: "size", message: "Size is missing." });
  }
  return { size: null, warnings, errors, action: rawSize ? "unparsed" : "missing" };
}

export function resolveFlavor(product) {
  const warnings = [];
  const original =
    String(product?.original_flavor || product?.flavor || "").trim() ||
    unrecognizedFlavorToken(textBlob(product)) ||
    "";
  const fromExplicit = canonicalFlavor(product?.flavor);
  const primary = fromExplicit || primaryFlavorFrom(product);
  const unrecognized = unrecognizedFlavorToken(textBlob(product));
  if (unrecognized && !canonicalFlavor(unrecognized)) {
    warnings.push({
      type: "unrecognized_flavor",
      field: "flavor",
      message: `Flavor token "${unrecognized}" is not in the canonical list. Flagged for review; stored as original until mapped.`,
    });
  }
  return {
    flavor: primary || "original",
    original_flavor: original || (primary && primary !== "original" ? originalFromName(product, primary) : original),
    warnings,
  };
}

function originalFromName(product, canonical) {
  const blob = fold(textBlob(product));
  for (const [from, to] of Object.entries(
    // lazy import avoided; scan blob for a token that maps to canonical
    { fresa: "strawberry", toronja: "grapefruit", pina: "pineapple", limon: "lemon" }
  )) {
    if (to === canonical && blob.includes(from)) return from;
  }
  return canonical;
}

export function resolveBrand(product) {
  const brand = String(product?.brand || "").trim();
  if (brand && !/^(unknown|n\/a|null|none)$/i.test(brand)) {
    return { brand, action: "ok", errors: [] };
  }
  const name = String(product?.item_name || "").trim();
  const token = name.split(/[,\-–/]/)[0]?.trim().split(/\s+/).slice(0, 3).join(" ");
  if (token && token.length >= 2 && !/^\d/.test(token)) {
    return {
      brand: token,
      action: "filled_from_name",
      errors: [],
      warnings: [{ type: "null_field", field: "brand", message: `Filled empty brand from product name ("${token}").` }],
    };
  }
  return {
    brand: "",
    action: "missing",
    errors: [{ type: "null_field", field: "brand", message: "Brand is missing." }],
    warnings: [],
  };
}

export function validateBarcode(upc) {
  const digits = normalizeGtin(upc);
  if (!digits) {
    return { ok: false, upc: "", error: { type: "invalid_barcode", field: "upc", message: "Barcode is missing." } };
  }
  if (![8, 12, 13, 14].includes(digits.length)) {
    return {
      ok: false,
      upc: digits,
      error: {
        type: "invalid_barcode",
        field: "upc",
        message: `Barcode ${digits} has ${digits.length} digits; GTIN must be 8, 12, 13, or 14.`,
      },
    };
  }
  if (!isValidGtin(digits)) {
    return {
      ok: false,
      upc: digits,
      error: {
        type: "invalid_barcode",
        field: "upc",
        message: `Barcode ${digits} fails the GS1 check digit.`,
      },
    };
  }
  return { ok: true, upc: digits };
}

/**
 * Validate one catalog product. Returns fixes to apply and errors that block a strict insert.
 */
export function validateCatalogProduct(product, { strict = false, duplicateUpcs = [] } = {}) {
  const errors = [];
  const warnings = [];
  const fixes = {};
  const itemName = String(product?.item_name || product?.product_name || "").trim();
  if (!itemName) {
    errors.push({ type: "null_field", field: "item_name", message: "Product name is required." });
  } else if (itemName !== product?.item_name) {
    fixes.item_name = itemName;
  }

  const barcode = validateBarcode(product?.upc);
  if (!barcode.ok && barcode.error) errors.push(barcode.error);

  const brand = resolveBrand({ ...product, item_name: itemName });
  if (brand.brand && brand.brand !== product?.brand) fixes.brand = brand.brand;
  errors.push(...(brand.errors || []));
  warnings.push(...(brand.warnings || []));

  const sized = resolveSize({ ...product, item_name: itemName });
  errors.push(...sized.errors);
  warnings.push(...sized.warnings);
  if (sized.size) {
    fixes.size = sized.size.formatted;
    fixes.size_value = sized.size.amount;
    fixes.size_unit = sized.size.unit;
  } else if (sized.action?.startsWith("rejected")) {
    fixes.size = null;
    fixes.size_value = null;
    fixes.size_unit = null;
  }

  const flavored = resolveFlavor({ ...product, item_name: itemName });
  warnings.push(...flavored.warnings);
  fixes.flavor = flavored.flavor || "original";
  if (flavored.original_flavor) fixes.original_flavor = flavored.original_flavor;

  if (duplicateUpcs.length) {
    errors.push({
      type: "duplicate",
      field: "identity",
      message: `Same brand + flavor + size already uses GTIN ${duplicateUpcs.join(", ")}. One product should have one GTIN.`,
    });
  }

  const blocking = strict
    ? errors
    : errors.filter((row) => row.type === "invalid_barcode" && row.message.includes("missing"));

  let validation_status = "valid";
  if (errors.length) validation_status = sized.action?.startsWith("rejected") || barcode.ok === false ? "rejected" : "review";
  if (!errors.length && warnings.length) validation_status = "warning";
  if (errors.some((row) => row.type === "invalid_barcode")) validation_status = "rejected";

  return {
    ok: blocking.length === 0 && Boolean(itemName) && (strict ? barcode.ok && Boolean(sized.size) && Boolean(brand.brand) : true),
    strict_ok:
      barcode.ok &&
      Boolean(itemName) &&
      Boolean(brand.brand) &&
      Boolean(sized.size) &&
      Boolean(fixes.flavor) &&
      !errors.some((row) => row.type === "duplicate"),
    upc: barcode.upc || String(product?.upc || ""),
    errors,
    warnings,
    fixes,
    size_action: sized.action,
    brand_action: brand.action,
    validation_status,
    normalized: {
      upc: barcode.upc || String(product?.upc || ""),
      item_name: itemName,
      brand: brand.brand || product?.brand || null,
      size: sized.size?.formatted || null,
      size_value: sized.size?.amount ?? null,
      size_unit: sized.size?.unit || null,
      flavor: fixes.flavor,
      original_flavor: fixes.original_flavor || null,
    },
  };
}

export function sizeIdentityKey(brand, flavor, sizeValue, sizeUnit) {
  const b = fold(brand);
  const f = canonicalFlavor(flavor) || fold(flavor) || "original";
  const unit = canonicalUnit(sizeUnit) || fold(sizeUnit);
  const amount = Number(sizeValue);
  if (!b || !Number.isFinite(amount) || !unit) return "";
  return `${b}|${f}|${amount}|${unit}`;
}

export { isCanonicalFlavor, flavorsFromText, canonicalFlavor };
