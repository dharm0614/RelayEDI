/**
 * Railway cron / worker entry for Mexican retail GTIN harvest.
 *
 *   node scripts/harvestMexicanRetailGtins.js
 *   MEXICAN_HARVEST_QUERY_LIMIT=40 node scripts/harvestMexicanRetailGtins.js
 *
 * Resumable via catalog_jobs.mexican_retail_harvest_v1.
 * Does not overwrite user_correction or user_verified catalog rows.
 *
 * Railway: deploy as a SEPARATE cron service (do not put cronSchedule on the
 * web service). Daily at 07:00 UTC. Vision uses CLAUDE_API_KEY only — the same
 * project Shared Variable as invoice OCR. Missing CLAUDE_API_KEY fails the job.
 * Optional env: MEXICAN_HARVEST_QUERY_LIMIT, MEXICAN_HARVEST_ML_ITEMS,
 * MEXICAN_HARVEST_SKIP_RETAILERS, MEXICAN_HARVEST_SKIP_IMPORTERS=0 with
 * VILORE_CATALOG_URL / MARQUEZ_CATALOG_URL / DIAZ_FOODS_CATALOG_URL /
 * LA_FE_CATALOG_URL / MEXILINK_CATALOG_URL / EL_GUAPO_CATALOG_URL,
 * MEXICAN_HARVEST_GAPS_ONLY=1 to process catalog_gaps and nothing else.
 * Listing-photo barcode harvest is off unless MEXICAN_HARVEST_LISTING_IMAGES=1
 * (that pass was a one-shot collector, not part of the daily cron).
 * US retailers (Kroger API, HEB/Walmart US/Target pages) run unless
 * MEXICAN_HARVEST_SKIP_US=1. After Go-UPC, harvest lookups try UPCitemdb,
 * Barcode Lookup (BARCODE_LOOKUP_API_KEY), then EAN-Search (EAN_SEARCH_API_TOKEN).
 */
import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool } from "../lib/db.js";
import { requireClaudeApiKey } from "../lib/claudeApiKey.js";
import { runMexicanRetailHarvest } from "../services/mexicanRetailHarvestService.js";
import { runMexicoCentralRegression } from "./matcherRegression.js";
import { matchInvoiceItems, invalidateProductCache } from "../services/upcMatcher.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = process.env.HARVEST_REPORT_DIR || path.join(__dirname, "../reports");

async function groceryMatchRate() {
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/mexico-central-2000001-lines.json"), "utf8"));
  invalidateProductCache();
  let matched = 0;
  const missing = [];
  for (const line of fixture) {
    const hit = (await matchInvoiceItems([{ item_name: line.item_name, size: line.size }], { liveRemote: false }))[0]?.match;
    if (hit?.upc) matched += 1;
    else missing.push(line.item_name);
  }
  return { total: fixture.length, matched, rate: fixture.length ? matched / fixture.length : 0, missing };
}

async function main() {
  requireClaudeApiKey("Mexican harvest job");
  const report = await runMexicanRetailHarvest({
    queryLimit: process.env.MEXICAN_HARVEST_QUERY_LIMIT,
    itemLimit: process.env.MEXICAN_HARVEST_ML_ITEMS,
    resetCursor: process.env.MEXICAN_HARVEST_RESET === "1",
    skipRetailers: process.env.MEXICAN_HARVEST_SKIP_RETAILERS === "1",
    skipImporters: process.env.MEXICAN_HARVEST_SKIP_IMPORTERS !== "0",
  });
  const mexico = await runMexicoCentralRegression().catch((err) => ({ error: err.message }));
  const grocery = await groceryMatchRate().catch((err) => ({ error: err.message }));
  const blocked = (report.errors || []).filter((err) => err.status === 403 || /forbidden|challenge/i.test(String(err.error || err.skipped || "")));
  const out = {
    ...report,
    mexico_central: mexico,
    mexican_grocery_fixture: grocery,
    names_still_without_gtin: [
      ...new Set([...(grocery.missing || []), ...(mexico.misses || []).map((row) => row.name), ...(report.open_catalog_gaps || [])]),
    ],
    resolved_text_vs_image: {
      text_rows_added: report.text_added || 0,
      image_rows_added: report.image_added || 0,
      image_products_resolved: report.image_pass?.resolved || 0,
      image_products_review: report.image_pass?.review || 0,
      images_fetched: report.image_pass?.images_fetched || 0,
      decodes_attempted: report.image_pass?.decodes_attempted || 0,
      decodes_succeeded: report.image_pass?.decodes_succeeded || 0,
      vision_attempted: report.image_pass?.vision_attempted || 0,
    },
    network: {
      mercado_libre_blocked: blocked.some((err) => err.status === 403 || err.error === "ml_search_failed"),
      blocked_error_count: blocked.length,
      note:
        "api.mercadolibre.com often returns 403 from datacenter IPs. Deploy railway.mexican-harvest.json as a separate cron service; do not add cronSchedule to the web dyno. After text sources miss, listing photos (ML pictures[], Amazon MX / Walmart MX / Chedraui / Soriana galleries, Mexican-brand eBay, Open Food Facts image sets) are decoded then sent to Claude Vision. Google Image search is never used. Retailer search paths that robots.txt Disallow are skipped. Importer catalogs run when MEXICAN_HARVEST_SKIP_IMPORTERS=0 and the catalog URL env vars are set.",
    },
  };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const dest = path.join(OUT_DIR, "mexican-retail-harvest.json");
  fs.writeFileSync(dest, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
  console.log(`Wrote ${dest}`);
  await pool.end();
}

main().catch(async (err) => {
  console.error(err);
  await pool.end().catch(() => {});
  process.exit(1);
});
