/**
 * Re-run matching for unmatched or low-confidence invoice lines.
 * Does not overwrite high-confidence matches. Does not invent GTINs.
 */
import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool, query } from "../lib/db.js";
import { matchInvoiceItems, invalidateProductCache } from "../services/upcMatcher.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIDENCE_FLOOR = Number(process.env.REMATCH_MIN_CONFIDENCE || 0.8);

function matched(row) {
  return Boolean(row.matched_upc && String(row.matched_upc).trim());
}

function confidenceOf(row) {
  const score = Number(row.match_score);
  if (!Number.isFinite(score)) return matched(row) ? 1 : 0;
  return score;
}

function needsRematch(row) {
  if (!matched(row)) return true;
  return confidenceOf(row) < CONFIDENCE_FLOOR;
}

async function snapshot() {
  const invoices = (
    await query(
      `SELECT i.id, i.invoice_number, i.supplier_name, i.store_id, s.name AS store_name,
              COUNT(ii.id)::int AS total_items,
              SUM(CASE WHEN ii.matched_upc IS NULL OR btrim(ii.matched_upc) = '' THEN 1 ELSE 0 END)::int AS unmatched
       FROM invoices i
       JOIN stores s ON s.id = i.store_id
       LEFT JOIN invoice_items ii ON ii.invoice_id = i.id
       GROUP BY i.id, i.invoice_number, i.supplier_name, i.store_id, s.name
       ORDER BY i.id`
    )
  ).rows;
  const items = (
    await query(
      `SELECT ii.id, ii.invoice_id, ii.item_name, ii.product_size, ii.matched_upc, ii.match_score, ii.match_method, ii.category, ii.brand
       FROM invoice_items ii
       ORDER BY ii.invoice_id, ii.id`
    )
  ).rows;
  return { invoices, items };
}

function invoiceStats(invoices, items) {
  return invoices.map((inv) => {
    const rows = items.filter((item) => Number(item.invoice_id) === Number(inv.id));
    const hit = rows.filter(matched).length;
    return {
      invoice_id: inv.id,
      invoice_number: inv.invoice_number,
      supplier_name: inv.supplier_name,
      total_items: rows.length,
      matched: hit,
      unmatched: rows.length - hit,
      match_rate: rows.length ? Number(((hit / rows.length) * 100).toFixed(1)) : 0,
      unmatched_names: rows.filter((row) => !matched(row)).map((row) => row.item_name),
    };
  });
}

export async function rematchInvoices() {
  invalidateProductCache();
  const beforeSnap = await snapshot();
  const newly = [];
  const still = [];
  const skipped = [];

  const invoiceFilter = String(process.env.REMATCH_INVOICE_NUMBERS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const allowedIds = new Set(
    invoiceFilter.length
      ? beforeSnap.invoices
          .filter((inv) => invoiceFilter.includes(String(inv.invoice_number)) || invoiceFilter.includes(String(inv.id)))
          .map((inv) => Number(inv.id))
      : beforeSnap.invoices.map((inv) => Number(inv.id))
  );
  const before = invoiceStats(
    beforeSnap.invoices.filter((inv) => allowedIds.has(Number(inv.id))),
    beforeSnap.items.filter((item) => allowedIds.has(Number(item.invoice_id)))
  );

  for (const item of beforeSnap.items) {
    if (!allowedIds.has(Number(item.invoice_id))) continue;
    if (!needsRematch(item)) {
      skipped.push({ invoice_id: item.invoice_id, item_name: item.item_name, matched_upc: item.matched_upc });
      continue;
    }
    const result = await matchInvoiceItems([
      {
        item_name: item.item_name,
        size: item.product_size,
      },
    ]);
    process.stderr.write(`rematch ${item.invoice_id}:${item.id} ${item.item_name}\n`);
    const match = result[0]?.match || {};
    const upc = match.upc || null;
    const confidence = Number(match.confidence || 0);
    if (upc && confidence >= 0.4) {
      await query(
        `UPDATE invoice_items
         SET matched_upc = $1::varchar,
             match_score = $2::numeric,
             match_method = $3::text,
             match_note = $4::text,
             brand = COALESCE($5::text, brand),
             category = COALESCE($6::text, category)
         WHERE id = $7::int`,
        [
          upc,
          confidence,
          match.match_method || "fuzzy",
          match.match_note || null,
          match.brand || null,
          match.category || null,
          item.id,
        ]
      );
      newly.push({
        invoice_id: item.invoice_id,
        item_name: item.item_name,
        from: item.matched_upc || null,
        to: upc,
        method: match.match_method,
        matched_name: match.matched_name,
        confidence,
      });
    } else {
      if (matched(item)) {
        await query(
          `UPDATE invoice_items
           SET matched_upc = NULL,
               match_score = 0,
               match_method = 'none',
               match_note = NULL
           WHERE id = $1::int`,
          [item.id]
        );
      }
      still.push({ invoice_id: item.invoice_id, item_name: item.item_name, size: item.product_size || null });
    }
  }

  invalidateProductCache();
  const afterSnap = await snapshot();
  const after = invoiceStats(
    afterSnap.invoices.filter((inv) => allowedIds.has(Number(inv.id))),
    afterSnap.items.filter((item) => allowedIds.has(Number(item.invoice_id)))
  );
  const catalog = (await query("SELECT COUNT(*)::int AS n FROM upc_database")).rows[0].n;
  const sources = (await query("SELECT source, COUNT(*)::int AS n FROM upc_database GROUP BY source ORDER BY n DESC")).rows;
  const categories = (await query("SELECT category, COUNT(*)::int AS n FROM upc_database GROUP BY category ORDER BY n DESC")).rows;
  const beforeMatched = before.reduce((sum, row) => sum + row.matched, 0);
  const afterMatched = after.reduce((sum, row) => sum + row.matched, 0);
  const totalItems = after.reduce((sum, row) => sum + row.total_items, 0);
  const report = {
    generated_at: new Date().toISOString(),
    catalog_before: Number(process.env.UPC_CATALOG_BEFORE || 0) || null,
    catalog_size: catalog,
    sources,
    categories,
    sources_loaded: {
      open_food_facts: "Open Food Facts bulk TSV (static.openfoodfacts.org)",
      open_products_facts: "Open Products Facts bulk TSV",
      open_beauty_facts: "Open Beauty Facts bulk TSV",
      usda_fdc: "USDA FoodData Central branded foods CSV (GTIN column)",
      gs1_gdsn: "USDA branded foods with data_source=GDSN (GS1 US via GBFPD)",
      seed_curated: "Existing seed.sql, ethnic staples, tobacco staples, user corrections",
    },
    sources_not_loaded: [
      "GS1 Mexico portal has no public bulk GTIN dump; use Open Food Facts Mexico/750 harvest instead",
      "SAT CPS (c_ClaveProdServ) is a tax class list with no barcodes",
      "PROFECO Quién es Quién publishes prices, not GTINs",
      "GS1 USA GTIN lookup is not a free bulk dataset",
      "barcodelookup.com, open-barcode.com, upc-database.org require paid API keys",
      "ean-search.org free tier is rate-limited name search, not a bulk dump",
      "Go-UPC is barcode-only paid lookup used as a last resort, not a catalog dump",
    ],
    before,
    after,
    newly_matched: newly,
    still_unmatched: still,
    skipped_high_confidence: skipped.length,
    totals: {
      items: totalItems,
      matched_before: beforeMatched,
      matched_after: afterMatched,
      match_rate_before: totalItems ? Number(((beforeMatched / totalItems) * 100).toFixed(1)) : 0,
      match_rate_after: totalItems ? Number(((afterMatched / totalItems) * 100).toFixed(1)) : 0,
    },
  };
  const outDir = process.env.UPC_REPORT_DIR || path.join(__dirname, "../reports");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "upc-expansion-report.json"), JSON.stringify(report, null, 2));
  const lines = [
    "UPC DATABASE EXPANSION REPORT",
    `generated_at: ${report.generated_at}`,
    `catalog_before: ${report.catalog_before ?? "n/a"}`,
    `catalog_after: ${report.catalog_size}`,
    "",
    "Sources loaded:",
    ...Object.entries(report.sources_loaded).map(([k, v]) => `  - ${k}: ${v}`),
    "",
    "Sources not loaded (no public bulk dump / paid API):",
    ...report.sources_not_loaded.map((v) => `  - ${v}`),
    "",
    "Catalog by source:",
    ...report.sources.map((row) => `  ${row.source}: ${row.n}`),
    "",
    "Catalog by category:",
    ...report.categories.map((row) => `  ${row.category}: ${row.n}`),
    "",
    "Invoices before:",
    ...report.before.map((row) => `  #${row.invoice_number} (${row.supplier_name}): ${row.matched}/${row.total_items} (${row.match_rate}%)`),
    "",
    "Invoices after:",
    ...report.after.map((row) => `  #${row.invoice_number} (${row.supplier_name}): ${row.matched}/${row.total_items} (${row.match_rate}%)`),
    "",
    `Totals: ${report.totals.matched_before}/${report.totals.items} (${report.totals.match_rate_before}%) -> ${report.totals.matched_after}/${report.totals.items} (${report.totals.match_rate_after}%)`,
    "",
    "Newly matched:",
    ...(report.newly_matched.length ? report.newly_matched.map((row) => `  ${row.item_name} -> ${row.to} (${row.matched_name})`) : ["  none"]),
    "",
    "Still unmatched:",
    ...(report.still_unmatched.length ? report.still_unmatched.map((row) => `  ${row.item_name}`) : ["  none"]),
  ];
  fs.writeFileSync(path.join(outDir, "upc-expansion-report.txt"), lines.join("\n"));
  return report;
}

if (process.argv[1] && process.argv[1].endsWith("rematchInvoices.js")) {
  rematchInvoices()
    .then(async (report) => {
      console.log(JSON.stringify(report, null, 2));
      await pool.end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
