/**
 * Import a distributor item file (CSV or XLSX).
 *
 *   node scripts/importDistributorItems.js --distributor "Mexico Central" --file items.csv
 *   node scripts/importDistributorItems.js --distributor 12 --file items.xlsx --rematch
 */
import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool } from "../lib/db.js";
import { importDistributorCatalog, ensureDistributor } from "../services/distributorCatalogService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function arg(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1) return fallback;
  return process.argv[idx + 1] || fallback;
}

async function main() {
  const distributor = arg("distributor");
  const file = arg("file");
  if (!distributor || !file) {
    console.error("Usage: node scripts/importDistributorItems.js --distributor NAME_OR_ID --file catalog.csv|xlsx [--region USA] [--rematch]");
    process.exit(1);
  }
  const abs = path.isAbsolute(file) ? file : path.join(process.cwd(), file);
  const buffer = fs.readFileSync(abs);
  const filename = path.basename(abs);
  const created = await ensureDistributor({
    name: /^\d+$/.test(distributor) ? undefined : distributor,
    region: arg("region", "USA"),
  }).catch(() => null);
  const result = await importDistributorCatalog({
    distributorId: /^\d+$/.test(distributor) ? distributor : created?.id || distributor,
    csvText: /\.xlsx$/i.test(filename) ? "" : buffer.toString("utf8"),
    buffer,
    filename,
    rematch: process.argv.includes("--rematch"),
  });
  console.log(JSON.stringify({
    distributor: result.distributor,
    imported: result.imported,
    rejected: result.rejected,
    conflicts: result.conflicts,
    rematched: result.rematched,
    message: result.message,
  }, null, 2));
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => pool.end().catch(() => {}));
