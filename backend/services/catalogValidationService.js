import { query } from "../lib/db.js";
import { validateCatalogProduct } from "../lib/catalogValidator.js";
import { FLAVOR_CANONICAL, canonicalFlavor, normalizeFlavorKey } from "../lib/flavorCanonical.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { extractSize } from "./sizeExtractorService.js";
import { replaceProductAliases } from "./productAliasService.js";

const FAILURE_CAP = Number(process.env.VALIDATION_FAILURE_CAP || 8000);

export async function logValidationFailure({
  upc,
  itemName,
  source,
  failureType,
  fieldName,
  rawValue,
  message,
  severity = "error",
  payload = {},
} = {}) {
  const { rows } = await query(
    `INSERT INTO validation_failures
       (upc, item_name, source, failure_type, field_name, raw_value, message, severity, payload)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
     RETURNING *`,
    [
      upc || null,
      itemName || null,
      source || null,
      failureType,
      fieldName || null,
      rawValue == null ? null : String(rawValue).slice(0, 500),
      message,
      severity,
      JSON.stringify(payload),
    ]
  );
  return rows[0];
}

export async function logValidationIssues(product, result, { source, cap = FAILURE_CAP, logged = { n: 0 } } = {}) {
  const issues = [
    ...result.errors.map((row) => ({ ...row, severity: "error" })),
    ...result.warnings.map((row) => ({ ...row, severity: "warning" })),
  ];
  for (const issue of issues) {
    if (logged.n >= cap) break;
    logged.n += 1;
    await logValidationFailure({
      upc: result.upc || product.upc,
      itemName: result.normalized?.item_name || product.item_name,
      source: source || product.source,
      failureType: issue.type,
      fieldName: issue.field,
      rawValue: product[issue.field] ?? product.size,
      message: issue.message,
      severity: issue.severity,
      payload: { size_action: result.size_action, brand_action: result.brand_action },
    });
  }
  return logged.n;
}

export async function seedFlavorAliases() {
  const seen = new Set();
  for (const [original, canonical] of Object.entries(FLAVOR_CANONICAL)) {
    const normalized = normalizeFlavorKey(original);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    await query(
      `INSERT INTO flavor_aliases (original_text, original_normalized, canonical, source, status)
       VALUES ($1,$2,$3,'system','active')
       ON CONFLICT (original_normalized) DO UPDATE SET
         canonical = EXCLUDED.canonical,
         original_text = EXCLUDED.original_text`,
      [original.replace(/_/g, " "), normalized, canonical]
    );
  }
}

export async function upsertFlavorAlias(original, canonical, { source = "import", status = "active" } = {}) {
  const canon = canonicalFlavor(canonical) || canonical;
  const normalized = normalizeFlavorKey(original);
  if (!normalized || !canon) return null;
  const { rows } = await query(
    `INSERT INTO flavor_aliases (original_text, original_normalized, canonical, source, status)
     VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (original_normalized) DO UPDATE SET
       canonical = EXCLUDED.canonical,
       status = CASE WHEN flavor_aliases.status = 'rejected' THEN flavor_aliases.status ELSE EXCLUDED.status END
     RETURNING *`,
    [String(original).trim(), normalized, canon, source, status]
  );
  return rows[0];
}

export async function findDuplicateIdentity(product) {
  const brand = String(product.brand || "").trim();
  const flavor = product.flavor || "original";
  const size = product.size || extractSize(product.item_name);
  if (!brand || !size) return [];
  const { rows } = await query(
    `SELECT upc FROM upc_database
     WHERE upc <> $1
       AND lower(btrim(COALESCE(brand,''))) = lower(btrim($2))
       AND lower(COALESCE(flavor, 'original')) = lower($3)
       AND (
         lower(regexp_replace(COALESCE(size,''), '\\s+', '', 'g')) = lower(regexp_replace($4, '\\s+', '', 'g'))
         OR (size_value IS NOT NULL AND size_unit IS NOT NULL AND size = $4)
       )
     LIMIT 8`,
    [product.upc, brand, flavor, size]
  );
  return rows.map((row) => row.upc);
}

export async function applyCatalogFixes(upc, result, { notes } = {}) {
  if (!upc) return null;
  const n = result.normalized || {};
  const { rows } = await query(
    `UPDATE upc_database SET
       item_name = COALESCE($2, item_name),
       brand = COALESCE($3, brand),
       size = $4,
       size_value = $5,
       size_unit = $6,
       flavor = $7,
       original_flavor = COALESCE($8, original_flavor),
       validation_status = $9,
       validated_at = NOW(),
       validation_notes = $10,
       name_normalized = COALESCE($11, name_normalized)
     WHERE upc = $1
     RETURNING *`,
    [
      upc,
      n.item_name || null,
      n.brand || null,
      n.size,
      n.size_value,
      n.size_unit,
      n.flavor || "original",
      n.original_flavor,
      result.validation_status,
      notes || (result.errors[0]?.message || result.warnings[0]?.message || null),
      n.item_name ? normalizeName(n.item_name) : null,
    ]
  );
  const stored = rows[0];
  if (stored) {
    try {
      await replaceProductAliases(stored);
      if (stored.original_flavor && stored.flavor) {
        await upsertFlavorAlias(stored.original_flavor, stored.flavor, { source: "audit" });
      }
    } catch {
      // aliases table may not exist yet during migrate
    }
  }
  return stored;
}

export async function catalogHealthCounts() {
  const { rows } = await query(
    `SELECT
       COUNT(*)::int AS total,
       COUNT(*) FILTER (WHERE brand IS NULL OR btrim(brand) = '')::int AS null_brand,
       COUNT(*) FILTER (WHERE item_name IS NULL OR btrim(item_name) = '')::int AS null_name,
       COUNT(*) FILTER (WHERE size IS NULL OR btrim(size) = '')::int AS null_size,
       COUNT(*) FILTER (WHERE flavor IS NULL OR btrim(flavor) = '')::int AS null_flavor,
       COUNT(*) FILTER (WHERE size ~* 'cups' OR size ~* '^(grande|jumbo|pequeño|pequeno|chico)$')::int AS garbage_size,
       COUNT(*) FILTER (WHERE NOT gtin_check_digit_ok(upc))::int AS invalid_barcode,
       COUNT(*) FILTER (WHERE validation_status = 'valid')::int AS valid,
       COUNT(*) FILTER (WHERE validation_status = 'warning')::int AS warning,
       COUNT(*) FILTER (WHERE validation_status = 'rejected')::int AS rejected,
       COUNT(*) FILTER (WHERE validation_status = 'review')::int AS review,
       COUNT(*) FILTER (WHERE validation_status IS NULL)::int AS unvalidated
     FROM upc_database`
  );
  return rows[0];
}

export async function listValidationFailures({ limit = 50, offset = 0, type } = {}) {
  const params = [];
  let where = "reviewed_at IS NULL";
  if (type) {
    params.push(type);
    where += ` AND failure_type = $${params.length}`;
  }
  params.push(limit, offset);
  const { rows } = await query(
    `SELECT id, upc, item_name, source, failure_type, field_name, raw_value, message, severity, created_at
     FROM validation_failures
     WHERE ${where}
     ORDER BY created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params
  );
  const total = (
    await query(
      `SELECT COUNT(*)::int AS n FROM validation_failures WHERE reviewed_at IS NULL${type ? " AND failure_type = $1" : ""}`,
      type ? [type] : []
    )
  ).rows[0].n;
  return { rows, total };
}

export function qualityScore(counts, extra = {}) {
  const total = Number(counts.total || 0);
  if (!total) return 0;
  const invalid = Number(counts.invalid_barcode || 0);
  const garbage = Number(counts.garbage_size || 0);
  const nulls = Number(counts.null_brand || 0) + Number(counts.null_name || 0);
  const selfFail = Number(extra.self_match_failures || 0);
  const selfN = Number(extra.self_match_scanned || 0);
  const barcodeOk = (total - invalid) / total;
  const garbageOk = (total - garbage) / total;
  const namedOk = (total - nulls) / total;
  const selfOk = selfN ? (selfN - selfFail) / selfN : barcodeOk;
  return Number((100 * (0.35 * barcodeOk + 0.25 * garbageOk + 0.15 * namedOk + 0.25 * selfOk)).toFixed(3));
}

export { validateCatalogProduct };
