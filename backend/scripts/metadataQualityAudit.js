/**
 * Monthly catalog quality audit. Lists missing sizes, duplicate names,
 * and unmatched invoice lines. Does not invent GTINs.
 *
 *   npm run upc:audit-quality -- --category beverages --region Mexico
 */
import dotenv from "dotenv";
dotenv.config();
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool } from "../lib/db.js";
import { runAuditQuality } from "../services/matchingQualityService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function arg(name, fallback) {
  const flag = `--${name}`;
  const index = process.argv.indexOf(flag);
  if (index >= 0 && process.argv[index + 1] && !process.argv[index + 1].startsWith("--")) {
    return process.argv[index + 1];
  }
  const eq = process.argv.find((item) => item.startsWith(`${flag}=`));
  if (eq) return eq.slice(flag.length + 1);
  return fallback;
}

export async function metadataQualityAudit({ category, region } = {}) {
  const report = await runAuditQuality({
    category: category || arg("category", "beverages"),
    region: region || arg("region", "Mexico"),
  });
  const missingSize = report.findings.find((row) => row.field_name === "size" || row.field_name === "serving_size");
  const flavor = report.findings.find((row) => row.field_name === "flavor");
  const dupes = report.findings.find((row) => row.rule_type === "duplicate_gtin");
  const shaped = {
    ...report,
    missing_size: { count: missingSize?.count || 0, sample: missingSize?.sample || [] },
    beverages_without_flavor: flavor?.count || 0,
    duplicate_gtins: dupes?.sample || [],
  };
  const outDir = process.env.UPC_REPORT_DIR || path.join(__dirname, "../reports");
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "metadata-quality-audit.json"), JSON.stringify(shaped, null, 2));
  return shaped;
}

if (process.argv[1] && process.argv[1].endsWith("metadataQualityAudit.js")) {
  metadataQualityAudit()
    .then(async (report) => {
      console.log(JSON.stringify(report, null, 2));
      await pool.end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
