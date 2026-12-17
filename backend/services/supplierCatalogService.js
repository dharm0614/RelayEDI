import { query } from "../lib/db.js";
import { normalizeGtin, looksLikeBarcode } from "../lib/gtin.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { extractSize, normalizeSizeValue } from "./sizeExtractorService.js";
import { upsertCatalogProduct } from "./goUpcService.js";
import { invalidateProductCache, matchInvoiceItems } from "./upcMatcher.js";
import { validateCatalogProduct } from "../lib/catalogValidator.js";
import {
  findDuplicateIdentity,
  logValidationIssues,
  upsertFlavorAlias,
} from "./catalogValidationService.js";

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

export function parseSupplierCsv(text) {
  const raw = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = raw.split("\n").filter((line) => line.trim());
  if (!lines.length) return [];
  const headers = parseCsvLine(lines[0]).map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cols = parseCsvLine(line);
    const row = {};
    headers.forEach((header, i) => {
      row[header] = cols[i] || "";
    });
    return row;
  });
}

function cell(row, ...keys) {
  for (const key of keys) {
    const found = Object.keys(row || {}).find((name) => name.toLowerCase().replace(/[^a-z0-9]/g, "") === key);
    if (found && String(row[found] || "").trim()) return String(row[found]).trim();
  }
  return "";
}

export function mapSupplierRow(row, source = "supplier") {
  const upc = normalizeGtin(cell(row, "gtin", "upc", "ean", "barcode", "code"));
  if (!looksLikeBarcode(upc)) return null;
  const itemName = cell(row, "productname", "itemname", "name", "description", "product");
  if (!itemName) return null;
  const brand = cell(row, "brand", "manufacturer") || itemName.split(/\s+/)[0];
  const flavor = cell(row, "flavor", "sabor");
  const size = normalizeSizeValue(cell(row, "size", "packsize", "netcontents", "contents")) || extractSize(itemName);
  const itemNumber = cell(
    row,
    "itemnumber",
    "itemno",
    "itemnum",
    "sku",
    "vendorsku",
    "vendoritemno",
    "distributoritem",
    "productcode"
  );
  const name = flavor && !new RegExp(flavor, "i").test(itemName) ? `${itemName} ${flavor}` : itemName;
  return {
    upc,
    item_name: name,
    brand,
    description: flavor || null,
    pack_size: size,
    size,
    item_number: itemNumber || null,
    category: cell(row, "category") || "Beverages",
    source,
    weight: 40,
    name_normalized: normalizeName(name),
  };
}

export async function importSupplierCatalog({
  csvText,
  source = "supplier",
  organizationId = null,
  filename = null,
  createdBy = null,
  rematch = true,
} = {}) {
  const parsed = parseSupplierCsv(csvText);
  const imported = [];
  const rejected = [];
  const warnings = [];
  for (const raw of parsed) {
    const product = mapSupplierRow(raw, source);
    if (!product) {
      rejected.push({ row: raw, errors: [{ type: "null_field", message: "Row is missing a barcode or product name." }] });
      await logValidationIssues(
        { item_name: Object.values(raw || {})[0], source },
        {
          upc: null,
          errors: [{ type: "null_field", field: "upc", message: "Row is missing a barcode or product name." }],
          warnings: [],
        },
        { source }
      );
      continue;
    }
    const preview = validateCatalogProduct(product, { strict: true });
    if (preview.warnings.length) warnings.push({ upc: product.upc, warnings: preview.warnings });
    if (!preview.strict_ok) {
      rejected.push({ upc: product.upc, item_name: product.item_name, errors: preview.errors });
      await logValidationIssues(product, preview, { source });
      continue;
    }
    const dupes = await findDuplicateIdentity(preview.normalized);
    if (dupes.length) {
      preview.errors.push({
        type: "duplicate",
        field: "identity",
        message: `Same brand + flavor + size already uses ${dupes.join(", ")}`,
      });
      preview.strict_ok = false;
      rejected.push({ upc: product.upc, item_name: product.item_name, errors: preview.errors });
      await logValidationIssues(product, preview, { source });
      continue;
    }
    try {
      const stored = await upsertCatalogProduct({ ...product, ...preview.normalized, source }, { strict: true });
      if (product.description) await upsertFlavorAlias(product.description, preview.normalized.flavor, { source });
      imported.push(stored || product);
    } catch (err) {
      rejected.push({ upc: product.upc, item_name: product.item_name, errors: err.validation?.errors || [{ message: err.message }] });
    }
  }
  invalidateProductCache();

  let newlyMatched = 0;
  let rematched = 0;
  if (rematch && imported.length) {
    const unmatched = (
      await query(
        `SELECT ii.id, ii.item_name, ii.product_size
         FROM invoice_items ii
         WHERE ii.matched_upc IS NULL OR btrim(ii.matched_upc) = ''
         ORDER BY ii.id DESC
         LIMIT 500`
      )
    ).rows;
    for (const item of unmatched) {
      rematched += 1;
      const hit = (await matchInvoiceItems([{ item_name: item.item_name, size: item.product_size }], { liveRemote: false }))[0]
        ?.match;
      if (!hit?.upc) continue;
      await query(
        `UPDATE invoice_items
         SET matched_upc = $1, match_score = $2, match_method = $3, match_note = $4,
             brand = COALESCE($5, brand), category = COALESCE($6, category),
             match_candidates = $7::jsonb
         WHERE id = $8`,
        [
          hit.upc,
          hit.confidence || 0,
          hit.match_method || "fuzzy",
          hit.match_note || null,
          hit.brand || null,
          hit.category || null,
          JSON.stringify(hit.candidates || []),
          item.id,
        ]
      );
      newlyMatched += 1;
    }
  }

  const notes =
    rejected.length || warnings.length
      ? `${imported.length} rows valid, ${rejected.length} rows rejected, ${warnings.length} rows with warnings.${
          newlyMatched > 0 ? ` ${newlyMatched} unmatched invoice line${newlyMatched === 1 ? "" : "s"} now have barcodes.` : ""
        }`
      : newlyMatched > 0
        ? `${imported.length} new products available, match rate improved by ${newlyMatched} line${newlyMatched === 1 ? "" : "s"}.`
        : `${imported.length} catalog row${imported.length === 1 ? "" : "s"} imported.`;

  const batch = (
    await query(
      `INSERT INTO catalog_imports (organization_id, source, filename, rows_read, rows_imported, newly_matched, notes, created_by, rows_rejected, rows_warnings)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [organizationId, source, filename, parsed.length, imported.length, newlyMatched, notes, createdBy, rejected.length, warnings.length]
    )
  ).rows[0];

  return {
    import: batch,
    imported: imported.length,
    rejected: rejected.length,
    warnings: warnings.length,
    rejected_rows: rejected.slice(0, 50),
    warning_rows: warnings.slice(0, 50),
    rows_read: parsed.length,
    rematched,
    newly_matched: newlyMatched,
    message: notes,
    upcs: imported.map((row) => row.upc),
  };
}
