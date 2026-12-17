/**
 * (distributor, item number) → GTIN aliases shared by every store on that
 * distributor. Conflicts are queued for review instead of overwriting.
 */
import { query } from "../lib/db.js";
import { isValidGtin, looksLikeBarcode, normalizeGtin } from "../lib/gtin.js";
import { rememberNameAlias } from "./goUpcService.js";

const ALIAS_WEIGHT = 90;

export function normalizeItemNumber(value) {
  const raw = String(value || "").trim().replace(/\s+/g, " ");
  if (!raw) return "";
  if (looksLikeBarcode(raw) && isValidGtin(normalizeGtin(raw))) return "";
  return raw.slice(0, 80);
}

export async function lookupDistributorItemAlias(itemNumber, distributorIds) {
  const sku = normalizeItemNumber(itemNumber) || String(itemNumber || "").trim();
  if (!sku || !distributorIds?.length) return null;
  try {
    const { rows } = await query(
      `SELECT a.gtin AS upc,
              COALESCE(d.product_name, a.product_name) AS item_name,
              NULL::text AS brand,
              COALESCE(d.flavor, NULL) AS description,
              COALESCE(d.pack_size, a.pack_size) AS pack_size,
              COALESCE(d.pack_size, a.pack_size) AS size,
              d.category,
              a.source,
              $3::int AS weight,
              lower(COALESCE(d.product_name, a.product_name, '')) AS name_normalized
       FROM distributor_item_aliases a
       LEFT JOIN distributor_catalog_items d
         ON d.distributor_id = a.distributor_id AND d.gtin = a.gtin
       WHERE a.distributor_id = ANY($1::int[])
         AND lower(a.item_number) = lower($2)
       ORDER BY a.updated_at DESC
       LIMIT 1`,
      [distributorIds, sku, ALIAS_WEIGHT]
    );
    if (rows[0]) return rows[0];
    const catalog = (
      await query(
        `SELECT d.gtin AS upc,
                d.product_name AS item_name,
                NULL::text AS brand,
                d.flavor AS description,
                d.pack_size,
                d.pack_size AS size,
                d.category,
                d.source,
                $3::int AS weight,
                lower(d.product_name) AS name_normalized
         FROM distributor_catalog_items d
         WHERE d.distributor_id = ANY($1::int[])
           AND lower(d.item_number) = lower($2)
         ORDER BY d.updated_at DESC
         LIMIT 1`,
        [distributorIds, sku, ALIAS_WEIGHT]
      )
    ).rows[0];
    return catalog || null;
  } catch {
    return null;
  }
}

export async function rememberDistributorItemAlias({
  distributorId,
  itemNumber,
  gtin,
  productName = null,
  packSize = null,
  source = "user_correction",
} = {}) {
  const sku = normalizeItemNumber(itemNumber) || String(itemNumber || "").trim();
  const code = normalizeGtin(gtin);
  const distId = Number(distributorId);
  if (!sku || !code || !Number.isInteger(distId) || distId <= 0) {
    return { stored: false, conflict: null };
  }
  if (!isValidGtin(code) && !looksLikeBarcode(code)) {
    return { stored: false, conflict: null };
  }
  const existing = (
    await query(
      `SELECT * FROM distributor_item_aliases
       WHERE distributor_id = $1 AND lower(item_number) = lower($2)
       LIMIT 1`,
      [distId, sku]
    )
  ).rows[0];
  if (existing && normalizeGtin(existing.gtin) !== code) {
    const conflict = await recordCatalogConflict({
      distributorId: distId,
      itemNumber: sku,
      incomingGtin: code,
      existingGtin: existing.gtin,
      productName,
      existingName: existing.product_name,
      reason: "item_number_gtin_mismatch",
      payload: { source, existing },
    });
    return { stored: false, conflict };
  }
  if (existing) {
    await query(
      `UPDATE distributor_item_aliases
       SET product_name = COALESCE($3, product_name),
           pack_size = COALESCE($4, pack_size),
           source = CASE
             WHEN distributor_item_aliases.source = 'user_correction' THEN distributor_item_aliases.source
             ELSE $5
           END,
           updated_at = NOW()
       WHERE id = $1`,
      [existing.id, sku, productName, packSize, source]
    );
    if (productName) await rememberNameAlias(productName, code, source).catch(() => null);
    return { stored: true, conflict: null, alias: existing };
  }
  const inserted = (
    await query(
      `INSERT INTO distributor_item_aliases
         (distributor_id, item_number, gtin, product_name, pack_size, source)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (distributor_id, item_number) DO UPDATE SET
         gtin = CASE
           WHEN distributor_item_aliases.gtin = EXCLUDED.gtin THEN EXCLUDED.gtin
           ELSE distributor_item_aliases.gtin
         END,
         product_name = COALESCE(EXCLUDED.product_name, distributor_item_aliases.product_name),
         pack_size = COALESCE(EXCLUDED.pack_size, distributor_item_aliases.pack_size),
         updated_at = NOW()
       RETURNING *`,
      [distId, sku, code, productName, packSize, source]
    )
  ).rows[0];
  if (productName) await rememberNameAlias(productName, code, source).catch(() => null);
  return { stored: true, conflict: null, alias: inserted };
}

export async function recordCatalogConflict({
  distributorId,
  itemNumber,
  incomingGtin,
  existingGtin,
  productName,
  existingName,
  reason,
  payload = {},
} = {}) {
  const row = (
    await query(
      `INSERT INTO distributor_catalog_conflicts
         (distributor_id, item_number, incoming_gtin, existing_gtin, product_name, existing_name, reason, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)
       RETURNING *`,
      [
        distributorId || null,
        itemNumber || null,
        incomingGtin || null,
        existingGtin || null,
        productName || null,
        existingName || null,
        reason,
        JSON.stringify(payload),
      ]
    )
  ).rows[0];
  return row;
}

export async function listCatalogConflicts({ status = "pending", limit = 100 } = {}) {
  const { rows } = await query(
    `SELECT c.*, s.supplier_name AS distributor_name
     FROM distributor_catalog_conflicts c
     LEFT JOIN regional_suppliers s ON s.id = c.distributor_id
     WHERE ($1::text IS NULL OR c.status = $1)
     ORDER BY c.created_at DESC
     LIMIT $2`,
    [status || null, Math.min(Number(limit) || 100, 500)]
  );
  return rows;
}

export async function resolveCatalogConflict(id, { status, gtin = null } = {}) {
  const next = status === "accepted" ? "accepted" : "rejected";
  const row = (
    await query(
      `UPDATE distributor_catalog_conflicts SET status = $2 WHERE id = $1 RETURNING *`,
      [id, next]
    )
  ).rows[0];
  if (!row) return null;
  if (next === "accepted" && row.distributor_id && row.item_number) {
    const code = normalizeGtin(gtin || row.incoming_gtin);
    await query(
      `INSERT INTO distributor_item_aliases (distributor_id, item_number, gtin, product_name, source)
       VALUES ($1,$2,$3,$4,'conflict_review')
       ON CONFLICT (distributor_id, item_number) DO UPDATE SET
         gtin = EXCLUDED.gtin,
         product_name = COALESCE(EXCLUDED.product_name, distributor_item_aliases.product_name),
         updated_at = NOW()`,
      [row.distributor_id, row.item_number, code, row.product_name]
    );
  }
  return row;
}

export async function distributorIdsForSupplierName(name) {
  const raw = String(name || "").trim();
  if (!raw) return [];
  try {
    const { rows } = await query(
      `SELECT id FROM regional_suppliers
       WHERE lower(supplier_name) = lower($1)
          OR $2 LIKE '%' || lower(supplier_name) || '%'
          OR lower(supplier_name) LIKE $3
       ORDER BY length(supplier_name) DESC
       LIMIT 8`,
      [raw, raw.toLowerCase(), `%${raw.toLowerCase()}%`]
    );
    return rows.map((row) => row.id);
  } catch {
    return [];
  }
}
