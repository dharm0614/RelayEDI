import { query } from "../lib/db.js";
import { inferBulkFormatFromText } from "./claudeVision.js";
import { parsePackAndSize } from "./sizeExtractorService.js";
import { clipText } from "../utils/text.js";

export const DEFAULT_PATTERNS = [
  { pattern_regex: String.raw`(\d+)\s*cases?\s+of\s+(\d+)`, units_group: 2, cases_group: 1, description: "7 cases of 12" },
  { pattern_regex: String.raw`(\d+)\s*[xX×]\s*(\d+)`, units_group: 2, cases_group: 1, description: "7x12 means 7 cases of 12" },
  { pattern_regex: String.raw`(\d+)\s*[xX×](?!\s*\d)`, units_group: null, cases_group: 1, description: "7x means 7 cases" },
  { pattern_regex: String.raw`(\d+)\s*/\s*(\d+)`, units_group: 2, cases_group: 1, description: "7/12 means 7 cases of 12" },
  { pattern_regex: String.raw`(\d+)\s*(?:units?|ct|count)\s*(?:per\s*(?:case|box))?`, units_group: 1, cases_group: null, description: "24 units per case" },
  { pattern_regex: String.raw`(?:case|box|carton)\s+of\s+(\d+)`, units_group: 1, cases_group: null, description: "case of 24" },
  { pattern_regex: String.raw`(\d+)\s*(?:pk|pack)`, units_group: 1, cases_group: null, description: "12pk" },
];

function money(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Number(n.toFixed(digits));
}

function normalizeUpc(value) {
  const digits = String(value || "").replace(/\D/g, "");
  return digits || null;
}

function upcCandidates(value) {
  const upc = normalizeUpc(value);
  if (!upc) return [];
  const trimmed = upc.replace(/^0+/, "") || "0";
  return [...new Set([upc, upc.padStart(12, "0"), upc.padStart(13, "0"), upc.padStart(14, "0"), trimmed])];
}

export function formatPricingDisplay({ case_quantity, units_per_case, per_unit_price, total_units }) {
  const cases = Number(case_quantity) || 1;
  const units = Number(units_per_case) || 1;
  const total = Number(total_units) || cases * units;
  const unitPrice = money(per_unit_price, 4);
  const shown = unitPrice === 0 ? "0.00" : String(Number(unitPrice));
  return `${cases} cases × ${units} units/case = ${total} total @ $${shown}/unit`;
}

export function parseBulkFormat(text, patterns = DEFAULT_PATTERNS) {
  const raw = String(text || "").trim();
  if (!raw || raw === "1") return null;

  const pack = parsePackAndSize(raw);
  if (pack?.units_per_case && pack.size) {
    const size = pack.size || null;
    return {
      case_quantity: null,
      units_per_case: pack.units_per_case,
      pack_with_size: Boolean(size),
      size,
      bulk_format: size ? `${pack.units_per_case}x${size}` : `${pack.units_per_case}pk`,
    };
  }

  const casesOf = raw.match(/(\d+)\s*cases?\s+of\s+(\d+)/i);
  if (casesOf) {
    return {
      case_quantity: Number(casesOf[1]),
      units_per_case: Number(casesOf[2]),
      bulk_format: `${casesOf[1]}x${casesOf[2]}`,
    };
  }

  const pair = raw.match(/(\d+)\s*[xX×]\s*(\d+)(?!\s*\.?\d*\s*(?:oz|ml|l|lt))/i);
  if (pair) {
    return {
      case_quantity: Number(pair[1]),
      units_per_case: Number(pair[2]),
      bulk_format: `${pair[1]}x${pair[2]}`,
    };
  }

  const casesOnly = raw.match(/(\d+)\s*[xX×](?!\s*\d)/);
  if (casesOnly) {
    return {
      case_quantity: Number(casesOnly[1]),
      units_per_case: null,
      bulk_format: `${casesOnly[1]}x`,
    };
  }

  const slash = raw.match(/(\d+)\s*\/\s*(\d+)/);
  if (slash) {
    return {
      case_quantity: Number(slash[1]),
      units_per_case: Number(slash[2]),
      bulk_format: `${slash[1]}/${slash[2]}`,
    };
  }

  for (const pattern of patterns) {
    let regex;
    try {
      regex = new RegExp(pattern.pattern_regex, "i");
    } catch {
      continue;
    }
    const match = raw.match(regex);
    if (!match) continue;
    const units = pattern.units_group != null ? Number(match[pattern.units_group]) : null;
    const cases = pattern.cases_group != null ? Number(match[pattern.cases_group]) : null;
    if ((!Number.isFinite(units) || units <= 0) && (!Number.isFinite(cases) || cases <= 0)) continue;
    return {
      units_per_case: Number.isFinite(units) && units > 0 ? units : null,
      case_quantity: Number.isFinite(cases) && cases > 0 ? cases : null,
      bulk_format: match[0].replace(/\s+/g, ""),
      description: pattern.description || null,
    };
  }
  return null;
}

export function resolveCaseQuantity({ parsed, quantity, unitsPerCase, unitOfMeasure }) {
  if (parsed?.case_quantity) return parsed.case_quantity;
  const qty = Number(quantity) || 0;
  const uom = String(unitOfMeasure || "").toLowerCase();
  if (/case|box|carton|\bcs\b/.test(uom) && qty > 0) return qty;
  if (unitsPerCase && qty === unitsPerCase) return 1;
  if (unitsPerCase && qty > unitsPerCase && qty % unitsPerCase === 0) return qty / unitsPerCase;
  if (qty > 0) return qty;
  return 1;
}

export function calculatePricing({ unitsPerCase, caseQuantity, totalPrice, caseCost, perUnitPrice }) {
  const units = Math.max(1, Number(unitsPerCase) || 1);
  const cases = Math.max(0, Number(caseQuantity) || 0) || 1;
  const totalUnits = units * cases;
  let lineTotal = Number(totalPrice);
  let nextCaseCost = Number(caseCost);
  let nextPerUnit = Number(perUnitPrice);

  if (Number.isFinite(lineTotal) && lineTotal > 0) {
    nextCaseCost = money(lineTotal / cases, 2);
    nextPerUnit = money(nextCaseCost / units, 4);
  } else {
    if (!Number.isFinite(nextCaseCost) || nextCaseCost <= 0) {
      if (Number.isFinite(nextPerUnit) && nextPerUnit > 0) nextCaseCost = nextPerUnit * units;
      else nextCaseCost = 0;
    }
    if (!Number.isFinite(nextPerUnit) || nextPerUnit <= 0) {
      nextPerUnit = units ? nextCaseCost / units : 0;
    }
    lineTotal = nextCaseCost * cases;
  }

  const priced = {
    units_per_case: units,
    case_quantity: cases,
    quantity_of_cases: cases,
    case_cost: money(nextCaseCost, 2),
    per_unit_price: money(nextPerUnit, 4),
    total_units: totalUnits,
    extended_price: money(lineTotal, 2),
    bulk_format: `${cases}x${units}`,
  };
  priced.display_string = formatPricingDisplay(priced);
  return priced;
}

export async function loadPackagePatterns() {
  try {
    const { rows } = await query(
      "SELECT pattern_regex, units_group, cases_group, description FROM package_format_patterns ORDER BY id"
    );
    if (rows.length) return rows;
  } catch {
    // Patterns table may not exist in unit tests.
  }
  return DEFAULT_PATTERNS;
}

export async function lookupCatalogPackage(matchedUpc, productName = "") {
  const candidates = upcCandidates(matchedUpc);
  if (candidates.length) {
    const { rows } = await query(
      `SELECT upc, item_name, standard_package_format, units_per_package, standard_case_cost, per_unit_price, package_confirmed
       FROM upc_database
       WHERE regexp_replace(upc, '[^0-9]', '', 'g') = ANY($1::text[])
          OR right(regexp_replace(upc, '[^0-9]', '', 'g'), 12) = ANY($2::text[])
       ORDER BY package_confirmed DESC, (units_per_package IS NOT NULL) DESC, weight DESC NULLS LAST
       LIMIT 1`,
      [candidates, candidates.map((code) => code.slice(-12))]
    );
    if (rows[0]) return rows[0];
  }

  const name = String(productName || "").trim();
  if (name.length < 3) return null;
  const tokens = name
    .split(/\s+/)
    .filter((token) => token.length > 2)
    .slice(0, 3);
  if (!tokens.length) return null;
  const { rows } = await query(
    `SELECT upc, item_name, standard_package_format, units_per_package, standard_case_cost, per_unit_price, package_confirmed
     FROM upc_database
     WHERE item_name ILIKE $1
       AND units_per_package IS NOT NULL
     ORDER BY package_confirmed DESC, weight DESC NULLS LAST
     LIMIT 1`,
    [`%${tokens.join("%")}%`]
  );
  return rows[0] || null;
}

async function lookupLearnedPackage(productName) {
  const name = String(productName || "").trim();
  if (!name) return null;
  const { rows } = await query(
    `SELECT field_corrected, new_value, COUNT(*)::int AS n
     FROM upc_corrections
     WHERE lower(product_name) = lower($1)
       AND field_corrected IN ('units_per_case', 'case_cost', 'per_unit_price')
     GROUP BY field_corrected, new_value
     ORDER BY n DESC`,
    [name]
  );
  if (!rows.length) return null;
  const pick = (field) => rows.find((row) => row.field_corrected === field);
  const units = Number(pick("units_per_case")?.new_value);
  const caseCost = Number(pick("case_cost")?.new_value);
  if (!Number.isFinite(units) && !Number.isFinite(caseCost)) return null;
  return {
    units_per_package: Number.isFinite(units) ? units : null,
    standard_case_cost: Number.isFinite(caseCost) ? caseCost : null,
    learned: true,
  };
}

export async function parseAndCalculatePricing({
  productName,
  bulkFormat,
  totalPrice,
  quantity,
  matchedUpc,
  unitPrice,
  unitOfMeasure,
  patterns,
  catalog,
  extractedUnitsPerCase,
} = {}) {
  const patternList = patterns || (await loadPackagePatterns().catch(() => DEFAULT_PATTERNS));
  const parsed = parseBulkFormat(bulkFormat, patternList) || parseBulkFormat(productName, patternList);
  const catalogRow =
    catalog !== undefined ? catalog : await lookupCatalogPackage(matchedUpc, productName).catch(() => null);
  const lineTotal = Number(totalPrice) || (Number(unitPrice) && Number(quantity) ? Number(unitPrice) * Number(quantity) : 0);

  const catalogUnits = Number(catalogRow?.units_per_package) || null;
  const parsedUnits = Number(parsed?.units_per_case) || null;
  const extractedUnits = Number(extractedUnitsPerCase) || null;
  const units = extractedUnits || parsedUnits || catalogUnits || 1;
  const cases = resolveCaseQuantity({
    parsed: extractedUnits ? null : parsed,
    quantity,
    unitsPerCase: units,
    unitOfMeasure,
  });
  const mismatch = parsedUnits && catalogUnits && parsedUnits !== catalogUnits ? catalogUnits : null;

  let source = "line";
  if (extractedUnits) source = "line";
  else if (catalogUnits) source = "database";
  else if (parsed) source = "regex";

  const looksBulk = Boolean(bulkFormat) || /\d+\s*[xX×/]/.test(String(productName || ""));
  if (!catalogUnits && !parsed && looksBulk) {
    const learned = await lookupLearnedPackage(productName).catch(() => null);
    if (learned?.units_per_package) {
      const priced = calculatePricing({
        unitsPerCase: learned.units_per_package,
        caseQuantity: cases,
        totalPrice: lineTotal || Number(unitPrice) || 0,
      });
      priced.pricing_source = "regex";
      priced.source = "regex";
      priced.package_mismatch = false;
      priced.expected_units_per_case = null;
      return priced;
    }

    const inferred = await inferBulkFormatFromText({
      productName,
      bulkFormat,
      quantity,
      totalPrice: lineTotal,
    });
    if (inferred?.units_per_case || inferred?.case_quantity) {
      const priced = calculatePricing({
        unitsPerCase: inferred.units_per_case || units,
        caseQuantity: inferred.case_quantity || cases,
        totalPrice: lineTotal || Number(unitPrice) || 0,
      });
      priced.pricing_source = "claude_vision";
      priced.source = "claude_vision";
      priced.package_mismatch = false;
      priced.expected_units_per_case = null;
      await rememberInferredPackage({ productName, matchedUpc, priced }).catch(() => {});
      return priced;
    }
  }

  const priced = calculatePricing({
    unitsPerCase: units,
    caseQuantity: cases,
    totalPrice: lineTotal || Number(unitPrice) || 0,
  });
  if (parsed?.bulk_format && !parsed?.units_per_case && priced.units_per_case) {
    priced.bulk_format = `${priced.case_quantity}x${priced.units_per_case}`;
  } else if (parsed?.bulk_format && parsed.units_per_case) {
    priced.bulk_format = `${priced.case_quantity}x${priced.units_per_case}`;
  }
  priced.display_string = formatPricingDisplay(priced);
  priced.pricing_source = source;
  priced.source = source;
  priced.package_mismatch = Boolean(mismatch);
  priced.expected_units_per_case = mismatch;
  return priced;
}

async function rememberInferredPackage({ productName, matchedUpc, priced }) {
  await query(
    `INSERT INTO upc_corrections (product_name, upc, field_corrected, old_value, new_value)
     VALUES ($1,$2,'units_per_case',NULL,$3), ($1,$2,'case_cost',NULL,$4)`,
    [productName || null, normalizeUpc(matchedUpc), String(priced.units_per_case), String(priced.case_cost)]
  );
  const upc = normalizeUpc(matchedUpc);
  if (!upc) return;
  await query(
    `UPDATE upc_database
     SET units_per_package = COALESCE(units_per_package, $2),
         standard_case_cost = COALESCE(standard_case_cost, $3),
         per_unit_price = COALESCE(per_unit_price, $4),
         standard_package_format = COALESCE(standard_package_format, $5),
         updated_at = NOW()
     WHERE upc = $1`,
    [upc, priced.units_per_case, priced.case_cost, priced.per_unit_price, clipText(priced.bulk_format, 100)]
  );
}

export async function logPricingCorrection({
  productName,
  upc,
  field,
  oldValue,
  newValue,
  userId,
  storeId,
  invoiceItemId,
}) {
  await query(
    `INSERT INTO upc_corrections (product_name, upc, field_corrected, old_value, new_value, user_id, store_id, invoice_item_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      productName || null,
      normalizeUpc(upc),
      field,
      oldValue == null ? null : String(oldValue),
      newValue == null ? null : String(newValue),
      userId || null,
      storeId || null,
      invoiceItemId || null,
    ]
  );
}

export async function applyPricingCorrection({ item, body, userId, storeId }) {
  const units = body.units_per_case != null ? Number(body.units_per_case) : Number(item.units_per_case) || 1;
  const cases = body.case_quantity != null ? Number(body.case_quantity) : Number(item.case_quantity || item.quantity) || 1;
  let caseCost = body.case_cost != null ? Number(body.case_cost) : Number(item.case_cost);
  let perUnit = body.per_unit_price != null ? Number(body.per_unit_price) : Number(item.per_unit_price);
  if (body.case_cost != null && body.per_unit_price == null && units) {
    perUnit = caseCost / units;
  }
  if (body.per_unit_price != null && body.case_cost == null && units) {
    caseCost = perUnit * units;
  }
  const priced = calculatePricing({
    unitsPerCase: units,
    caseQuantity: cases,
    totalPrice: body.extended_price != null ? Number(body.extended_price) : caseCost * cases,
    caseCost,
    perUnitPrice: perUnit,
  });
  if (body.bulk_format) priced.bulk_format = String(body.bulk_format);

  const { rows } = await query(
    `UPDATE invoice_items
     SET units_per_case = $1,
         case_quantity = $2,
         quantity = $2,
         case_cost = $3,
         per_unit_price = $4,
         total_units = $5,
         extended_price = $6,
         total_price = $6,
         unit_price = $3,
         bulk_format = $7,
         pricing_source = 'user_correction',
         package_mismatch = FALSE,
         corrected_by_user = $8
     WHERE id = $9
     RETURNING *`,
    [
      priced.units_per_case,
      priced.case_quantity,
      priced.case_cost,
      priced.per_unit_price,
      priced.total_units,
      priced.extended_price,
      priced.bulk_format,
      userId || null,
      item.id,
    ]
  );

  const fields = [
    ["units_per_case", item.units_per_case, priced.units_per_case],
    ["case_cost", item.case_cost, priced.case_cost],
    ["per_unit_price", item.per_unit_price, priced.per_unit_price],
  ];
  for (const [field, oldValue, newValue] of fields) {
    if (String(oldValue ?? "") === String(newValue ?? "")) continue;
    await logPricingCorrection({
      productName: item.item_name,
      upc: item.matched_upc,
      field,
      oldValue,
      newValue,
      userId,
      storeId,
      invoiceItemId: item.id,
    });
  }

  const upc = normalizeUpc(item.matched_upc);
  if (upc) {
    await query(
      `UPDATE upc_database
       SET units_per_package = $2,
           standard_case_cost = $3,
           per_unit_price = $4,
           standard_package_format = $5,
           package_correction_count = package_correction_count + 1,
           package_confirmed = CASE WHEN package_correction_count + 1 >= 3 THEN TRUE ELSE package_confirmed END,
           updated_at = NOW()
       WHERE upc = $1`,
      [upc, priced.units_per_case, priced.case_cost, priced.per_unit_price, clipText(priced.bulk_format, 100)]
    );
  }

  return rows[0];
}
