/**
 * Seed Mexico Central / harvest open gaps onto the store Needs-scan list.
 * Does not invent GTINs. Scanning later writes the alias for every store.
 */
import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { query, pool } from "../lib/db.js";
import { seedHarvestOpenGaps } from "../services/catalogScanService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const rows = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/harvest-open-gaps.json"), "utf8"));
  if (rows.length !== 35) {
    throw new Error(`Expected 35 harvest gap names, got ${rows.length}`);
  }
  const store = (
    await query(
      `SELECT s.id, s.name, o.slug
       FROM stores s
       JOIN organizations o ON o.id = s.organization_id
       WHERE o.slug = 'example-mart'
       ORDER BY s.id
       LIMIT 1`
    )
  ).rows[0];
  if (!store) throw new Error("Example Mart store not found.");
  await query(fs.readFileSync(path.join(__dirname, "../db/migrations/027_harvest_gap_source.sql"), "utf8"));
  const seeded = await seedHarvestOpenGaps({ storeId: store.id, rows });
  const pending = (
    await query(
      `SELECT COUNT(*)::int AS n FROM catalog_gaps WHERE source = 'harvest_gap' AND status IS DISTINCT FROM 'resolved'`
    )
  ).rows[0].n;
  console.log(
    JSON.stringify(
      {
        store: store.name,
        seeded: seeded.length,
        pending_harvest_gaps: pending,
        names: seeded.map((row) => row.product_name),
      },
      null,
      2
    )
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end().catch(() => {}));
