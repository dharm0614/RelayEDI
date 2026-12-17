/**
 * Weekly catalog refresh: re-download free bulk dumps, merge, upsert.
 * Does not wipe seed or user_correction rows.
 *
 * Intended schedule: Monday 02:00 UTC
 *   SKIP_UPC_DOWNLOAD=0 node scripts/weeklyUpcRefresh.js
 */
import dotenv from "dotenv";
dotenv.config();

import { pool, query } from "../lib/db.js";
import { loadAllUpcSources } from "./loadAllUpcSources.js";
import { loadMexicanBarcodes } from "./loadMexicanBarcodes.js";
import { runMexicanRetailHarvest } from "../services/mexicanRetailHarvestService.js";
import { runDailyHealth } from "./catalogHealthMonitor.js";

const ALERT_NEW = Number(process.env.UPC_ALERT_NEW_COUNT || 10000);

async function main() {
  const before = (await query("SELECT COUNT(*)::int AS n FROM upc_database")).rows[0].n;
  const result = await loadAllUpcSources({ skipDownload: process.env.SKIP_UPC_DOWNLOAD === "1" });
  const added = result.after - before;
  if (added > ALERT_NEW) {
    console.warn(`ALERT: catalog grew by ${added} GTINs (threshold ${ALERT_NEW})`);
  }
  const mexican =
    process.env.SKIP_MEXICAN_HARVEST === "1"
      ? { skipped: true }
      : await loadMexicanBarcodes().catch((err) => ({ error: err.message }));
  const mexicanRetail =
    process.env.SKIP_MEXICAN_RETAIL_HARVEST === "1"
      ? { skipped: true }
      : await runMexicanRetailHarvest({
          queryLimit: Number(process.env.MEXICAN_HARVEST_WEEKLY_LIMIT || 20),
          skipRetailers: process.env.MEXICAN_HARVEST_SKIP_RETAILERS === "1",
          skipImporters: process.env.MEXICAN_HARVEST_SKIP_IMPORTERS !== "0",
        }).catch((err) => ({ error: err.message }));
  const health = await runDailyHealth().catch((err) => ({ error: err.message, pass: false }));
  console.log(
    JSON.stringify(
      {
        before,
        after: result.after,
        added,
        sources: result.sources,
        mergeStats: result.mergeStats,
        mexican_barcodes: mexican,
        mexican_retail_harvest: mexicanRetail,
        daily_health: health,
      },
      null,
      2
    )
  );
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
