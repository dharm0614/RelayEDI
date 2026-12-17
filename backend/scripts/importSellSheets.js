/**
 * One-time importer / manufacturer sell-sheet parser.
 * Accepts CSV, XLSX, or a pasted text dump. Valid GTINs go to review or live
 * catalog depending on --live.
 *
 *   node scripts/importSellSheets.js --file vilore.xlsx --source vilore
 */
import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import { pool, query } from "../lib/db.js";
import { parseXlsxRows, looksLikeXlsx } from "../lib/xlsxRows.js";
import { parseSupplierCsv, mapSupplierRow } from "../services/supplierCatalogService.js";
import { parseImporterCatalogText } from "../lib/mexicanRetailHarvest.js";
import { isValidGtin, looksLikeBarcode } from "../lib/gtin.js";
import { upsertCatalogProduct, rememberNameAlias } from "../services/goUpcService.js";

function arg(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx === -1) return fallback;
  return process.argv[idx + 1] || fallback;
}

function rowsFromFile(abs) {
  const buffer = fs.readFileSync(abs);
  const filename = path.basename(abs);
  if (looksLikeXlsx(buffer, filename)) return parseXlsxRows(buffer);
  if (/\.csv$/i.test(filename)) return parseSupplierCsv(buffer.toString("utf8"));
  return parseImporterCatalogText(buffer.toString("utf8"), arg("source", "sell_sheet"));
}

async function main() {
  const file = arg("file");
  const source = `importer:${arg("source", "sell_sheet")}`;
  const live = process.argv.includes("--live");
  if (!file) {
    console.error("Usage: node scripts/importSellSheets.js --file catalog.xlsx --source vilore [--live]");
    process.exit(1);
  }
  const abs = path.isAbsolute(file) ? file : path.join(process.cwd(), file);
  const parsed = rowsFromFile(abs);
  let imported = 0;
  let review = 0;
  let rejected = 0;
  for (const raw of parsed) {
    const mapped = raw.upc ? raw : mapSupplierRow(raw, source);
    const upc = mapped?.upc || raw.upc;
    const name = mapped?.item_name || raw.item_name;
    if (!looksLikeBarcode(upc) || !isValidGtin(upc) || !name) {
      rejected += 1;
      continue;
    }
    if (live) {
      await upsertCatalogProduct({ ...mapped, upc, item_name: name, source }, { strict: false });
      await rememberNameAlias(name, upc, source);
      imported += 1;
    } else {
      await query(
        `INSERT INTO mexican_gtin_review (upc, item_name, brand, size, source, query_name, confidence, payload, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'pending')
         ON CONFLICT (upc, source, query_name) DO NOTHING`,
        [
          upc,
          name,
          mapped?.brand || null,
          mapped?.size || mapped?.pack_size || null,
          source,
          name,
          0.7,
          JSON.stringify({ sell_sheet: path.basename(abs) }),
        ]
      );
      review += 1;
    }
  }
  console.log(JSON.stringify({ file: abs, imported, review, rejected, live, source }, null, 2));
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => pool.end().catch(() => {}));
