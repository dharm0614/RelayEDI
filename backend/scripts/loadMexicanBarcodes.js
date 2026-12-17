/**
 * Load Mexican GTINs from Open Food Facts / Products / Beauty.
 * Also backfills printed 750* barcodes already captured on invoices.
 *
 *   node scripts/loadMexicanBarcodes.js
 */
import dotenv from "dotenv";
dotenv.config();

import { pool, query } from "../lib/db.js";
import { UPC_CACHE_KEY } from "../lib/config.js";
import { cacheDel } from "../services/cacheService.js";
import { invalidateProductCache } from "../services/upcMatcher.js";
import { extractPrintedBarcode, isValidGtin, normalizeGtin } from "../lib/gtin.js";
import { ITEM_NAME_UPSERT_SQL, NAME_NORMALIZED_UPSERT_SQL } from "../lib/catalogName.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { extractSize } from "../services/sizeExtractorService.js";
import { collectMexicanBarcodeRows, isGs1MexicoGtin } from "../lib/mexicanBarcodeHarvest.js";

async function upsertRows(rows) {
  if (!rows.length) return 0;
  const chunkSize = 200;
  let upserted = 0;
  for (let i = 0; i < rows.length; i += chunkSize) {
    const chunk = rows.slice(i, i + chunkSize);
    const values = [];
    const params = [];
    chunk.forEach((item, index) => {
      const o = index * 10;
      values.push(
        `($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},$${o + 6},$${o + 7},$${o + 8},$${o + 9},$${o + 10})`
      );
      params.push(
        item.upc,
        item.item_name,
        item.brand,
        item.description,
        item.pack_size,
        item.size || extractSize(item.pack_size) || extractSize(item.item_name) || null,
        item.category,
        item.source,
        item.weight,
        item.name_normalized || normalizeName(item.item_name)
      );
    });
    const result = await query(
      `INSERT INTO upc_database (upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized)
       VALUES ${values.join(",")}
       ON CONFLICT (upc) DO UPDATE SET
         item_name = ${ITEM_NAME_UPSERT_SQL},
         brand = COALESCE(NULLIF(upc_database.brand, ''), EXCLUDED.brand),
         description = COALESCE(upc_database.description, EXCLUDED.description),
         pack_size = COALESCE(upc_database.pack_size, EXCLUDED.pack_size),
         size = COALESCE(upc_database.size, EXCLUDED.size),
         category = CASE
           WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.category
           ELSE EXCLUDED.category
         END,
         weight = GREATEST(upc_database.weight, EXCLUDED.weight),
         name_normalized = ${NAME_NORMALIZED_UPSERT_SQL},
         source = CASE
           WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.source
           ELSE upc_database.source
         END`,
      params
    );
    upserted += result.rowCount || 0;
  }
  return upserted;
}

async function harvestPrintedFromInvoices() {
  try {
    const result = await query(
      `SELECT item_name, matched_upc, brand, category
       FROM invoice_items
       WHERE matched_upc LIKE '750%'
          OR item_name LIKE '%750%'
          OR item_name LIKE '%0-750%'
       LIMIT 50000`
    );
    const rows = [];
    for (const item of result.rows) {
      const fromMatch = isGs1MexicoGtin(normalizeGtin(item.matched_upc))
        ? normalizeGtin(item.matched_upc)
        : null;
      const fromName = extractPrintedBarcode(item.item_name);
      const upc = fromMatch || (isGs1MexicoGtin(fromName) ? fromName : null);
      if (!upc || !isValidGtin(upc)) continue;
      const name = String(item.item_name || "").replace(/\s+/g, " ").trim();
      if (name.length < 3) continue;
      rows.push({
        upc,
        item_name: name.slice(0, 240),
        brand: item.brand || null,
        description: null,
        pack_size: null,
        size: extractSize(name),
        category: item.category || "Grocery",
        source: "invoice_print",
        weight: 18,
        name_normalized: normalizeName(name),
      });
    }
    return rows;
  } catch (err) {
    return { error: err.message, rows: [] };
  }
}

export async function loadMexicanBarcodes({ fetchImpl } = {}) {
  const harvested = await collectMexicanBarcodeRows({ fetchImpl });
  const printed = await harvestPrintedFromInvoices();
  const printedRows = Array.isArray(printed) ? printed : printed.rows || [];
  const byUpc = new Map(harvested.rows.map((row) => [row.upc, row]));
  for (const row of printedRows) {
    const prev = byUpc.get(row.upc);
    if (!prev || row.weight > prev.weight) byUpc.set(row.upc, row);
  }
  const rows = [...byUpc.values()];
  const upserted = await upsertRows(rows);
  await cacheDel(UPC_CACHE_KEY);
  invalidateProductCache();
  const mexicoPrefix = (
    await query(`SELECT COUNT(*)::int AS n FROM upc_database WHERE upc LIKE '750%'`)
  ).rows[0].n;
  return {
    harvested: harvested.rows.length,
    printed: printedRows.length,
    upserted,
    mexico_prefix_in_catalog: mexicoPrefix,
    stats: harvested.stats,
    printed_error: printed?.error || null,
  };
}

if (process.argv[1] && process.argv[1].endsWith("loadMexicanBarcodes.js")) {
  loadMexicanBarcodes()
    .then(async (result) => {
      console.log(JSON.stringify(result, null, 2));
      await pool.end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
