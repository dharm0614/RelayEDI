import dotenv from "dotenv";
dotenv.config();
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool } from "../lib/db.js";
import { importSupplierCatalog } from "../services/supplierCatalogService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const file = process.argv[2];
if (!file) {
  console.error("Usage: node scripts/importSupplierCatalog.js <catalog.csv> [source]");
  process.exit(1);
}
const source = process.argv[3] || `supplier_${path.basename(file, path.extname(file)).replace(/[^a-z0-9]+/gi, "_").toLowerCase()}`;
const csvText = fs.readFileSync(path.resolve(file), "utf8");
const result = await importSupplierCatalog({
  csvText,
  source,
  filename: path.basename(file),
  rematch: process.env.SUPPLIER_REMATCH !== "0",
});
console.log(JSON.stringify({ message: result.message, imported: result.imported, rejected: result.rejected, warnings: result.warnings, newly_matched: result.newly_matched, upcs: result.upcs }, null, 2));
await pool.end();
