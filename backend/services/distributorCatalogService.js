/**
 * Seed the gap-filler from a wholesaler catalog before a store onboards.
 *
 * Same GTIN from two distributors is a regional variant: both catalog rows
 * are kept. upc_database still has one row per GTIN (highest-confidence
 * source wins) so matching stays barcode-keyed.
 */
import { query } from "../lib/db.js";
import { looksLikeBarcode, isValidGtin } from "../lib/gtin.js";
import { upsertCatalogProduct, rememberNameAlias } from "./goUpcService.js";
import { invalidateProductCache, SOURCE_CONFIDENCE } from "./upcMatcher.js";
import { upsertFlavorAlias } from "./catalogValidationService.js";
import { parseSupplierCsv, mapSupplierRow } from "./supplierCatalogService.js";
import { parseXlsxRows, looksLikeXlsx } from "../lib/xlsxRows.js";
import {
  normalizeItemNumber,
  rememberDistributorItemAlias,
  recordCatalogConflict,
} from "./distributorItemAliasService.js";
import { AppError } from "../utils/errors.js";

const SOURCE = "distributor_catalog";
const WEIGHT = SOURCE_CONFIDENCE.distributor_catalog * 10;

export async function resolveDistributor(distributorId) {
  const raw = String(distributorId || "").trim();
  if (!raw) throw new AppError("distributorId is required.", 400);
  if (/^\d+$/.test(raw)) {
    const row = (await query(`SELECT * FROM regional_suppliers WHERE id = $1`, [Number(raw)])).rows[0];
    if (row) return row;
  }
  const byName = (
    await query(
      `SELECT * FROM regional_suppliers
       WHERE lower(supplier_name) = lower($1)
       ORDER BY id
       LIMIT 1`,
      [raw]
    )
  ).rows[0];
  if (byName) return byName;
  throw new AppError(`Distributor ${raw} is not in regional_suppliers.`, 404);
}

export async function ensureDistributor({ name, region = "USA", categories = [] } = {}) {
  const supplier_name = String(name || "").trim();
  if (!supplier_name) throw new AppError("Distributor name is required.", 400);
  const existing = (
    await query(
      `SELECT * FROM regional_suppliers WHERE lower(supplier_name) = lower($1) AND lower(region) = lower($2)`,
      [supplier_name, region]
    )
  ).rows[0];
  if (existing) return existing;
  const inserted = (
    await query(
      `INSERT INTO regional_suppliers (supplier_name, region, categories, source, confidence)
       VALUES ($1,$2,$3::jsonb,$4,$5)
       RETURNING *`,
      [supplier_name, region, JSON.stringify(categories), SOURCE, SOURCE_CONFIDENCE.distributor_catalog]
    )
  ).rows[0];
  return inserted;
}

function flavorFrom(row, mapped) {
  return (
    mapped?.description ||
    Object.entries(row || {}).find(([key]) => /flavor|sabor/i.test(key))?.[1] ||
    null
  );
}

function cellCost(row) {
  const found = Object.keys(row || {}).find((name) => /^(cost|price|casecost|wholesale)$/i.test(name.replace(/[^a-z]/gi, "")));
  if (!found) return null;
  const n = Number(String(row[found]).replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse a wholesaler CSV or row list without touching the database.
 * Used by tests and as a preview before ingest.
 */
export function previewDistributorCatalog(csvText, { rows: givenRows } = {}) {
  const parsed = givenRows || parseSupplierCsv(csvText);
  const rows = [];
  const rejected = [];
  for (const raw of parsed) {
    const mapped = mapSupplierRow(raw, SOURCE);
    if (!mapped || !looksLikeBarcode(mapped.upc) || !isValidGtin(mapped.upc)) {
      rejected.push({ row: raw, errors: [{ type: "invalid_barcode", message: "Row is missing a valid GTIN." }] });
      continue;
    }
    rows.push({
      ...mapped,
      item_number: mapped.item_number || null,
      weight: WEIGHT,
      flavor: flavorFrom(raw, mapped),
      cost: cellCost(raw),
    });
  }
  return { rows, rejected, rows_read: parsed.length };
}

export function parseDistributorCatalogFile({ csvText, buffer, filename } = {}) {
  if (buffer && looksLikeXlsx(buffer, filename)) {
    return previewDistributorCatalog(null, { rows: parseXlsxRows(buffer) });
  }
  return previewDistributorCatalog(csvText || (buffer ? Buffer.from(buffer).toString("utf8") : ""));
}

export async function importDistributorCatalog({
  distributorId,
  csvText,
  buffer = null,
  filename = null,
  organizationId = null,
  createdBy = null,
  rematch = false,
} = {}) {
  const distributor = await resolveDistributor(distributorId);
  const preview = parseDistributorCatalogFile({ csvText, buffer, filename });
  const imported = [];
  const rejected = [...preview.rejected];
  const conflicts = [];
  const variants = [];

  for (const mapped of preview.rows) {
    if (!mapped.pack_size && mapped.size) mapped.pack_size = mapped.size;
    const itemNumber = normalizeItemNumber(mapped.item_number) || null;

    try {
      const existingItem = itemNumber
        ? (
            await query(
              `SELECT * FROM distributor_catalog_items
               WHERE distributor_id = $1 AND lower(item_number) = lower($2)
               LIMIT 1`,
              [distributor.id, itemNumber]
            )
          ).rows[0]
        : null;
      if (existingItem && existingItem.gtin !== mapped.upc) {
        const conflict = await recordCatalogConflict({
          distributorId: distributor.id,
          itemNumber,
          incomingGtin: mapped.upc,
          existingGtin: existingItem.gtin,
          productName: mapped.item_name,
          existingName: existingItem.product_name,
          reason: "item_number_gtin_mismatch",
          payload: { incoming: mapped, existing: existingItem },
        });
        conflicts.push(conflict);
        continue;
      }
      const existingGtin = (
        await query(
          `SELECT * FROM distributor_catalog_items WHERE distributor_id = $1 AND gtin = $2 LIMIT 1`,
          [distributor.id, mapped.upc]
        )
      ).rows[0];
      if (existingGtin) {
        const nameChanged =
          existingGtin.product_name &&
          String(existingGtin.product_name).trim().toLowerCase() !== String(mapped.item_name).trim().toLowerCase();
        const itemChanged =
          itemNumber &&
          existingGtin.item_number &&
          String(existingGtin.item_number).toLowerCase() !== String(itemNumber).toLowerCase();
        if (nameChanged || itemChanged) {
          const conflict = await recordCatalogConflict({
            distributorId: distributor.id,
            itemNumber: itemNumber || existingGtin.item_number,
            incomingGtin: mapped.upc,
            existingGtin: existingGtin.gtin,
            productName: mapped.item_name,
            existingName: existingGtin.product_name,
            reason: nameChanged ? "existing_row_name_mismatch" : "existing_row_item_number_mismatch",
            payload: { incoming: mapped, existing: existingGtin },
          });
          conflicts.push(conflict);
          continue;
        }
      }

      const stored = await upsertCatalogProduct(mapped, { strict: false });
      const flavor = mapped.flavor || flavorFrom(null, mapped);
      await query(
        `INSERT INTO distributor_catalog_items
           (distributor_id, gtin, product_name, pack_size, category, cost, flavor, source, item_number)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (distributor_id, gtin) DO UPDATE SET
           pack_size = COALESCE(EXCLUDED.pack_size, distributor_catalog_items.pack_size),
           category = COALESCE(EXCLUDED.category, distributor_catalog_items.category),
           cost = COALESCE(EXCLUDED.cost, distributor_catalog_items.cost),
           flavor = COALESCE(EXCLUDED.flavor, distributor_catalog_items.flavor),
           item_number = COALESCE(distributor_catalog_items.item_number, EXCLUDED.item_number),
           updated_at = NOW()`,
        [
          distributor.id,
          mapped.upc,
          mapped.item_name,
          mapped.pack_size || mapped.size || null,
          mapped.category,
          mapped.cost,
          flavor,
          SOURCE,
          itemNumber,
        ]
      );
      if (itemNumber) {
        const alias = await rememberDistributorItemAlias({
          distributorId: distributor.id,
          itemNumber,
          gtin: mapped.upc,
          productName: mapped.item_name,
          packSize: mapped.pack_size || mapped.size || null,
          source: SOURCE,
        });
        if (alias.conflict) {
          conflicts.push(alias.conflict);
          continue;
        }
      }
      await rememberNameAlias(mapped.item_name, mapped.upc, SOURCE).catch(() => null);
      const other = (
        await query(
          `SELECT distributor_id FROM distributor_catalog_items
           WHERE gtin = $1 AND distributor_id <> $2`,
          [mapped.upc, distributor.id]
        )
      ).rows;
      if (other.length) variants.push({ gtin: mapped.upc, other_distributors: other.length });
      if (flavor) {
        await upsertFlavorAlias(flavor, flavor, { source: SOURCE }).catch(() => null);
        await query(
          `INSERT INTO alias_rules (organization_id, category, region, alias_type, source_value, target_value, priority, active)
           VALUES (NULL, $1, $2, 'flavor', $3, $3, 5, TRUE)
           ON CONFLICT (category, region, alias_type, source_value) WHERE organization_id IS NULL
           DO UPDATE SET target_value = EXCLUDED.target_value, active = TRUE`,
          [mapped.category || "Tobacco", distributor.region || "USA", String(flavor).trim()]
        ).catch(() => null);
      }
      imported.push(stored || mapped);
    } catch (err) {
      rejected.push({ upc: mapped.upc, item_name: mapped.item_name, errors: [{ message: err.message }] });
    }
  }

  await query(
    `UPDATE regional_suppliers
     SET source = $2, confidence = $3, last_catalog_update = NOW()
     WHERE id = $1`,
    [distributor.id, SOURCE, SOURCE_CONFIDENCE.distributor_catalog]
  );
  invalidateProductCache();

  const notes = `${imported.length} distributor SKUs imported for ${distributor.supplier_name}. ${rejected.length} rejected. ${conflicts.length} flagged for review.${
    variants.length ? ` ${variants.length} GTINs also carried by another distributor (regional variants).` : ""
  }`;

  let batch = null;
  try {
    batch = (
      await query(
        `INSERT INTO catalog_imports (organization_id, source, filename, rows_read, rows_imported, newly_matched, notes, created_by, rows_rejected, rows_warnings)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING *`,
        [
          organizationId,
          SOURCE,
          filename,
          preview.rows_read,
          imported.length,
          0,
          notes,
          createdBy,
          rejected.length,
          conflicts.length,
        ]
      )
    ).rows[0];
  } catch {
    batch = null;
  }

  let rematched = 0;
  if (rematch && imported.length) {
    const { rematchUnmatchedWithUpc } = await import("./gapFillerService.js");
    const seen = new Set();
    for (const row of imported) {
      if (!row?.upc || seen.has(row.upc)) continue;
      seen.add(row.upc);
      rematched += await rematchUnmatchedWithUpc(row.upc, {
        method: "distributor_catalog",
        note: `Matched from ${distributor.supplier_name} item list.`,
      });
    }
  }

  return {
    import: batch,
    distributor: { id: distributor.id, name: distributor.supplier_name, region: distributor.region },
    imported: imported.length,
    rejected: rejected.length,
    conflicts: conflicts.length,
    conflict_rows: conflicts.slice(0, 50),
    regional_variants: variants.length,
    rejected_rows: rejected.slice(0, 50),
    rows_read: preview.rows_read,
    rematch,
    rematched,
    message: notes,
    upcs: imported.map((row) => row.upc),
    source_confidence: SOURCE_CONFIDENCE.distributor_catalog,
  };
}
