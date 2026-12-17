/**
 * Catalog scan mode: barcode + front photo → confirm → alias + rematch.
 * Needs-a-scan lists unmatched invoice lines for a store.
 */
import { query } from "../lib/db.js";
import { isValidGtin, looksLikeBarcode, normalizeGtin } from "../lib/gtin.js";
import { extractSize } from "./sizeExtractorService.js";
import { extractPackageLabel } from "./claudeVision.js";
import { upsertCatalogProduct, rememberNameAlias } from "./goUpcService.js";
import { applyUserCorrection } from "./userCorrectionService.js";
import { rememberDistributorItemAlias, distributorIdsForSupplierName } from "./distributorItemAliasService.js";
import { AppError } from "../utils/errors.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { gapKey } from "./gapWebSearchService.js";

export async function listNeedsScan({ storeId, limit = 100 } = {}) {
  const cap = Math.min(Number(limit) || 100, 400);
  const { rows: invoiceRows } = await query(
    `SELECT ii.id,
            ii.item_name,
            ii.product_size,
            ii.sku,
            ii.invoice_id,
            i.invoice_number,
            i.supplier_name,
            i.created_at
     FROM invoice_items ii
     JOIN invoices i ON i.id = ii.invoice_id
     WHERE i.store_id = $1
       AND (ii.matched_upc IS NULL OR btrim(ii.matched_upc) = '')
       AND COALESCE(ii.item_name, '') <> ''
     ORDER BY i.created_at DESC, ii.id
     LIMIT $2`,
    [storeId, cap]
  );
  const gaps = await query(
    `SELECT id, product_name, size_text, created_at, source
     FROM catalog_gaps
     WHERE status IS DISTINCT FROM 'resolved'
       AND source = 'harvest_gap'
       AND (store_id IS NULL OR store_id = $1)
     ORDER BY created_at DESC, id
     LIMIT $2`,
    [storeId, cap]
  ).catch(() => ({ rows: [] }));
  const harvestRows = (gaps.rows || []).map((row) => ({
    id: `gap:${row.id}`,
    catalog_gap_id: row.id,
    item_name: row.product_name,
    product_size: row.size_text,
    sku: null,
    invoice_id: null,
    invoice_number: null,
    supplier_name: "Harvest gap",
    created_at: row.created_at,
    source: "harvest_gap",
  }));
  const lines = invoiceRows.map((row) => ({ ...row, source: "invoice", catalog_gap_id: null }));
  return [...harvestRows, ...lines].slice(0, cap);
}

export async function seedHarvestOpenGaps({ storeId = null, rows = [] } = {}) {
  const seeded = [];
  for (const row of rows) {
    const name = String(row.item_name || row.product_name || "").trim();
    if (!name) continue;
    const size = row.size || row.product_size || extractSize(name) || null;
    const key = gapKey(name, size);
    const saved = (
      await query(
        `INSERT INTO catalog_gaps (gap_key, product_name, size_text, status, source, store_id, frequency)
         VALUES ($1,$2,$3,'pending_scan','harvest_gap',$4,1)
         ON CONFLICT (gap_key) DO UPDATE SET
           source = 'harvest_gap',
           store_id = COALESCE(EXCLUDED.store_id, catalog_gaps.store_id),
           product_name = EXCLUDED.product_name,
           size_text = COALESCE(EXCLUDED.size_text, catalog_gaps.size_text),
           status = CASE WHEN catalog_gaps.status = 'resolved' THEN catalog_gaps.status ELSE 'pending_scan' END,
           updated_at = NOW()
         RETURNING *`,
        [key, name, size, storeId]
      )
    ).rows[0];
    if (saved) seeded.push(saved);
  }
  return seeded;
}

export async function previewCatalogScan({
  barcode,
  photoBase64,
  mediaType = "image/jpeg",
  invoiceItemId = null,
} = {}) {
  const gtin = looksLikeBarcode(barcode) ? normalizeGtin(barcode) : null;
  if (!gtin || !isValidGtin(gtin)) {
    throw new AppError("Scan a valid 8 to 14 digit GTIN first.", 400);
  }
  let extracted = { brand: null, product_name: null, size: null, gtin };
  if (photoBase64) {
    extracted = await extractPackageLabel({
      base64: String(photoBase64).replace(/^data:[^;]+;base64,/, ""),
      mediaType,
    });
    extracted.gtin = extracted.gtin && isValidGtin(extracted.gtin) ? extracted.gtin : gtin;
  }
  let prefill = null;
  if (invoiceItemId) {
    prefill = (
      await query(
        `SELECT ii.id, ii.item_name, ii.product_size, ii.sku, i.supplier_name
         FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
         WHERE ii.id = $1`,
        [invoiceItemId]
      )
    ).rows[0];
  }
  return {
    gtin: extracted.gtin || gtin,
    brand: extracted.brand,
    product_name: extracted.product_name || prefill?.item_name || null,
    size: extracted.size || prefill?.product_size || null,
    sku: prefill?.sku || null,
    invoice_item: prefill || null,
  };
}

export async function confirmCatalogScan({
  userId,
  storeId,
  orgId,
  barcode,
  brand,
  productName,
  size,
  photoBase64 = null,
  mediaType = "image/jpeg",
  invoiceItemId = null,
  catalogGapId = null,
  sku = null,
} = {}) {
  const gtin = normalizeGtin(barcode);
  if (!isValidGtin(gtin)) throw new AppError("That barcode is not a valid GTIN.", 400);
  const name = String(productName || "").trim();
  if (!name) throw new AppError("Confirm the product name.", 400);
  const packSize = size || extractSize(name);
  const weightSource = "user_correction";
  const lineId = Number(invoiceItemId);
  invoiceItemId = Number.isInteger(lineId) && lineId > 0 ? lineId : null;
  const gapId = Number(String(catalogGapId || "").replace(/^gap:/i, ""));
  catalogGapId = Number.isInteger(gapId) && gapId > 0 ? gapId : null;

  const product = await upsertCatalogProduct({
    upc: gtin,
    item_name: name,
    brand: brand || name.split(/\s+/)[0],
    pack_size: packSize,
    size: packSize,
    category: "Grocery",
    source: weightSource,
    weight: 70,
    name_normalized: normalizeName(name),
  });
  await rememberNameAlias(name, gtin, "user_scan");

  let distributorId = null;
  let itemSku = sku;
  if (invoiceItemId) {
    const line = (
      await query(
        `SELECT ii.*, i.supplier_name, i.supplier, i.id AS invoice_id
         FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
         WHERE ii.id = $1`,
        [invoiceItemId]
      )
    ).rows[0];
    if (line) {
      itemSku = itemSku || line.sku;
      const ids = await distributorIdsForSupplierName(line.supplier_name || line.supplier);
      distributorId = ids[0] || null;
    }
  }
  if (distributorId && itemSku) {
    await rememberDistributorItemAlias({
      distributorId,
      itemNumber: itemSku,
      gtin,
      productName: name,
      packSize,
      source: "user_scan",
    });
  }

  const learned = await applyUserCorrection({
    userId,
    storeId,
    itemName: name,
    upc: gtin,
    sku: itemSku,
    distributorId,
    rematch: true,
  });

  let photo = null;
  if (photoBase64) {
    const bytes = Buffer.from(String(photoBase64).replace(/^data:[^;]+;base64,/, ""), "base64");
    photo = (
      await query(
        `INSERT INTO catalog_scan_photos
           (organization_id, store_id, user_id, invoice_item_id, gtin, brand, product_name, pack_size, photo, photo_media_type, source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'user_scan')
         RETURNING id, gtin, brand, product_name, pack_size, created_at`,
        [orgId || null, storeId || null, userId || null, invoiceItemId || null, gtin, brand, name, packSize, bytes, mediaType]
      )
    ).rows[0];
  }

  if (invoiceItemId) {
    await query(
      `UPDATE invoice_items
       SET matched_upc = $1,
           match_method = 'catalog_scan',
           match_note = 'Resolved from catalog scan',
           brand = COALESCE($2, brand),
           gap_status = 'resolved'
       WHERE id = $3 AND (matched_upc IS NULL OR btrim(matched_upc) = '')`,
      [gtin, brand, invoiceItemId]
    );
  }
  if (catalogGapId) {
    const { markGapResolved } = await import("./gapFillerService.js");
    await markGapResolved({ id: catalogGapId }, gtin, "catalog_scan");
  }

  return {
    product,
    photo,
    rematched: learned.rematched || 0,
    stores: learned.contribution?.stores || 1,
    promoted: product?.source === "user_verified",
  };
}
