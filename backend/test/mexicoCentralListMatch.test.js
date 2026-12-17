import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool, query } from "../lib/db.js";
import { extractPrintedBarcode } from "../lib/gtin.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { extractSize } from "../services/sizeExtractorService.js";
import { invalidateProductCache, matchInvoiceItems, searchNameFor } from "../services/upcMatcher.js";
import { renderPdfPageJpegs } from "../services/pdfTextService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(__dirname, "../fixtures/mexico-central-list-all-print-lines.json");
const LINES = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
const MIN_RATE = 0.6;

test("Mexico Central list sheets skip Jugo and keep the real brand", () => {
  assert.equal(searchNameFor("Jugo Zanamia con Durazno 25.4 Oz"), "zanamia peach");
  assert.match(searchNameFor("Taquis Fuego 20/200gr"), /takis/);
  assert.match(searchNameFor("Sabritas Cheto Bola 100 bag"), /cheetos|sabritas/);
  assert.match(searchNameFor("Nesquick Liquido Chocolate 14 oz"), /nesquik/);
});

test("CamScanner measure column sizes are read as printed", () => {
  assert.equal(extractSize("Sabritas Churrumais 185 gr"), "185g");
  assert.equal(extractSize("Zambos picosito 155 g"), "155g");
  assert.equal(extractSize("Topochico 600 OZ"), "600ml");
  assert.equal(extractSize("Manzanita Sol Vidrio Medio Litro 500 ml"), "500ml");
  assert.equal(extractSize("Foco Coco 17.6 Oz"), "17.6oz");
});

test("printed Mexican EAN on the name is used even with a bad check digit", () => {
  assert.equal(
    extractPrintedBarcode("ZAMBOS CEVICHE 24/5.46 OZ (155 GR) 7500894811041"),
    "7500894811041"
  );
});

test("Mexico Central List All PRINT lines match catalog barcodes on the website path", async () => {
  invalidateProductCache();
  await query(`DELETE FROM upc_name_aliases WHERE name_normalized = ANY($1::text[])`, [
    LINES.map((line) => normalizeName(line.item_name)),
  ]);
  const matched = await matchInvoiceItems(
    LINES.map((line) => ({ item_name: line.item_name })),
    { liveRemote: false, region: "Mexico", category: "beverages" }
  );
  const hits = matched.filter((row) => row.match?.upc);
  const rate = hits.length / matched.length;
  const unmatched = matched
    .filter((row) => !row.match?.upc)
    .map((row) => row.item_name);
  console.log(
    `Mexico Central List All PRINT: ${hits.length}/${matched.length} barcodes (${(rate * 100).toFixed(1)}%). Unmatched: ${unmatched.length}`
  );
  const unexpected = [];
  for (let i = 0; i < LINES.length; i += 1) {
    const line = LINES[i];
    const hit = matched[i].match;
    if (line.must_match && !hit?.upc) {
      unexpected.push({ name: line.item_name, method: hit?.match_method || "none" });
    }
  }
  assert.equal(unexpected.length, 0, `must-match lines missed: ${JSON.stringify(unexpected)}`);
  assert.ok(
    rate + 1e-9 >= MIN_RATE,
    `list-sheet match rate ${(rate * 100).toFixed(1)}% (${hits.length}/${matched.length}) dropped below ${MIN_RATE * 100}%`
  );
});

test("scanned PDF pages rasterize to JPEGs for the same vision path as photos", async () => {
  const kids = [3, 4, 5].map((n) => `${n} 0 R`).join(" ");
  const pageObjs = [3, 4, 5]
    .map((n) => `${n} 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>endobj`)
    .join("\n");
  const buffer = Buffer.from(
    `%PDF-1.1\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [${kids}] /Count 3 >>endobj\n${pageObjs}\ntrailer<< /Root 1 0 R >>\n%%EOF\n`
  );
  const pages = await renderPdfPageJpegs(buffer, { maxPages: 8, scale: 1, timeoutMs: 20000 });
  assert.equal(pages.length, 3);
  assert.equal(pages[0].mediaType, "image/jpeg");
  assert.ok(Buffer.from(pages[0].base64, "base64").length > 100);
});

test.after(async () => {
  try {
    await query("DELETE FROM upc_name_aliases WHERE source = 'invoice'");
  } catch {
    /* table may not exist in some suites */
  }
  await pool.end();
});
