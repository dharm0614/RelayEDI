import test from "node:test";
import assert from "node:assert/strict";
import { gtinCheckDigit, isValidGtin, normalizeGtin } from "../lib/gtin.js";
import { parseCoreMarkLine, parseCoreMarkText } from "../services/digitalInvoiceExtract.js";
import { extractInvoiceFromImage, pdfVisionFallback } from "../services/claudeVision.js";
import { EXTRACT_FAILED_PDF_MESSAGE, EXTRACT_SCANNED_PDF_MESSAGE, userVisibleExtractError } from "../utils/extractErrors.js";
import { extractPdfPageLines, pdfHasSelectableText } from "../services/pdfTextService.js";
import { detectSupplier } from "../services/matchingRulesService.js";
import { pool } from "../lib/db.js";

test("Core-Mark 11-digit codes become valid UPC-A with a check digit", () => {
  const body = "01111111111";
  const upc = `${body}${gtinCheckDigit(body)}`;
  assert.equal(upc.length, 12);
  assert.equal(isValidGtin(upc), true);
  assert.equal(normalizeGtin(body), upc);
});

test("parses a billed Core-Mark snack line including pack and wholesale cost", () => {
  const item = parseCoreMarkLine(
    "100001 01111111111 1 BX SAMPLE COOKIE 8/2.0 Z 1.00 10.0 8.00 4.00 4.00 T"
  );
  assert.equal(item.sku, "100001");
  assert.equal(item.upc, `01111111111${gtinCheckDigit("01111111111")}`);
  assert.equal(item.quantity, 1);
  assert.equal(item.unit_of_measure, "BX");
  assert.equal(item.size, "2.0oz");
  assert.equal(item.units_per_case, 8);
  assert.equal(item.unit_price, 4);
  assert.equal(item.extended_price, 4);
  assert.equal(item.unit_retail, 1);
  assert.match(item.item_name, /SAMPLE COOKIE/);
});

test("parses count packs, EA* deli, and milk pints", () => {
  const sausage = parseCoreMarkLine(
    "100002 02222222222 1 BX SAMPLE SAUSAGE 12 CT 1.00 10.0 12.00 6.00 6.00 T"
  );
  assert.equal(sausage.units_per_case, 12);
  assert.equal(sausage.size, "12ct");
  const deli = parseCoreMarkLine(
    "100003 03333333333 3 EA* SAMPLE BISCUIT 12/4.0 Z 2.00 10.0 6.00 1.00 3.00 T"
  );
  assert.equal(deli.quantity, 3);
  assert.equal(deli.unit_of_measure, "EA");
  assert.equal(deli.extended_price, 3);
  const milk = parseCoreMarkLine(
    "100004 04444444444 4 EA SAMPLE MILK 16Z 1 PT 1.00 D 10.0 4.00 1.00 4.00 T"
  );
  assert.equal(milk.size, "16oz");
  assert.equal(milk.extended_price, 4);
});

test("skips section headers and commodity totals", () => {
  assert.equal(parseCoreMarkLine("FAST FOOD ***"), null);
  assert.equal(parseCoreMarkLine("17 ** COMMODITY TOTAL 10.0 20.00 10.00 *"), null);
  assert.equal(parseCoreMarkLine("LESS SPECIAL DISCOUNT .50- .50-"), null);
});

test("RL snuff and nicotine-pouch lines parse with UPC, cost, and pack", () => {
  const grizzly = parseCoreMarkLine(
    "100005 05555555555 1 RL SAMPLE POUCH 5/TIN 2.00 A 10.0 8.00 4.00 4.00 T"
  );
  assert.equal(grizzly.sku, "100005");
  assert.equal(grizzly.upc, `05555555555${gtinCheckDigit("05555555555")}`);
  assert.equal(grizzly.unit_of_measure, "RL");
  assert.equal(grizzly.unit_price, 4);
  assert.equal(grizzly.units_per_case, 5);
  assert.equal(grizzly.unit_retail, 2);
  const zyn = parseCoreMarkLine(
    "100006 06666666666 3 RL SAMPLE MINT 5/15 CT 2.00 10.0 12.00 3.00 9.00 T"
  );
  assert.equal(zyn.unit_of_measure, "RL");
  assert.equal(zyn.unit_price, 3);
  assert.equal(zyn.unit_retail, 2);
  assert.equal(zyn.quantity, 3);
  assert.equal(zyn.units_per_case, 5);
});

test("existing BX EA CS CT PK DL lines still parse after adding RL", () => {
  const samples = [
    ["100001 01111111111 1 BX SAMPLE COOKIE 8/2.0 Z 1.00 10.0 8.00 4.00 4.00 T", "BX", 4],
    ["100003 03333333333 3 EA* SAMPLE BISCUIT 12/4.0 Z 2.00 10.0 6.00 1.00 3.00 T", "EA", 1],
    ["100007 07777777777 1 CS SAMPLE SODA 12/12.0 Z 2.00 10.0 24.00 12.00 12.00 T", "CS", 12],
    ["100008 08888888888 2 CT SAMPLE CIGS 4.00 10.0 8.00 10.00 20.00 T", "CT", 10],
    ["100009 09999999999 1 PK SAMPLE SNACK 12/1.0 Z 1.00 10.0 12.00 6.00 6.00 T", "PK", 6],
    ["100010 01010101010 4 DL SAMPLE COLA 24/12.0 Z 1.00 10.0 8.00 4.00 16.00 T", "DL", 4],
  ];
  for (const [line, uom, cost] of samples) {
    const item = parseCoreMarkLine(line);
    assert.ok(item, `dropped ${uom}: ${line}`);
    assert.equal(item.unit_of_measure, uom);
    assert.equal(item.unit_price, cost);
  }
});

test("LESS SPECIAL DISCOUNT lines net down the preceding item's cost", () => {
  const parsed = parseCoreMarkText(
    [
      "100007 07777777777 1 BX SAMPLE CRACKER 8/3.0 Z 1.00 10.0 8.00 5.00 5.00 T",
      "LESS SPECIAL DISCOUNT 1.00- 1.00-",
      "100008 08888888888 2 CT SAMPLE CIGS 4.00 10.0 8.00 10.00 20.00 T",
      "LESS SPECIAL DISCOUNT 1.00- 2.00-",
    ].join("\n")
  );
  assert.equal(parsed.items.length, 2);
  const goya = parsed.items[0];
  assert.equal(goya.unit_price, 4); // 5.00 - 1.00
  assert.equal(goya.extended_price, 4);
  const marlboro = parsed.items[1];
  assert.equal(marlboro.unit_price, 9); // 10.00 - 1.00
  assert.equal(marlboro.extended_price, 18); // 20.00 - 2.00
});

test("Core-Mark is a USA supplier, not Mexico beverages", async () => {
  const hit = await detectSupplier("CORE-MARK US, LLC");
  assert.ok(hit);
  assert.equal(hit.region, "USA");
});

test("PDF extract failures do not ask for a clearer photo", () => {
  const parseFail = new Error("Failed to parse invoice extraction: No JSON object");
  parseFail.isPdf = true;
  assert.equal(userVisibleExtractError(parseFail), EXTRACT_FAILED_PDF_MESSAGE);
  assert.equal(userVisibleExtractError(new Error(EXTRACT_SCANNED_PDF_MESSAGE)), EXTRACT_SCANNED_PDF_MESSAGE);
});

function emptyPdf(pageCount) {
  const kids = Array.from({ length: pageCount }, (_, i) => `${3 + i} 0 R`).join(" ");
  const pageObjs = Array.from(
    { length: pageCount },
    (_, i) => `${3 + i} 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>endobj`
  ).join("\n");
  return Buffer.from(
    `%PDF-1.1\n1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n2 0 obj<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>endobj\n${pageObjs}\ntrailer<< /Root 1 0 R >>\n%%EOF\n`
  );
}

test("scanned PDFs with more than two pages are sent to vision, not rejected", async () => {
  const buffer = emptyPdf(3);
  const extractedPdf = await extractPdfPageLines(buffer);
  assert.equal(extractedPdf.page_count, 3);
  assert.equal(pdfHasSelectableText(extractedPdf), false);
  assert.equal(pdfVisionFallback(extractedPdf), "vision");

  const prevClaude = process.env.CLAUDE_API_KEY;
  delete process.env.CLAUDE_API_KEY;
  try {
    await assert.rejects(
      () =>
        extractInvoiceFromImage({
          buffer,
          base64: buffer.toString("base64"),
          mediaType: "application/pdf",
        }),
      /CLAUDE_API_KEY is missing or invalid/
    );
  } finally {
    if (prevClaude) process.env.CLAUDE_API_KEY = prevClaude;
    else delete process.env.CLAUDE_API_KEY;
  }
});

test("very large scanned PDFs still ask the store to split the file", () => {
  assert.equal(
    pdfVisionFallback({ page_count: 21, text: "", pages: [] }),
    "reject_scanned"
  );
  assert.equal(
    pdfVisionFallback({ page_count: 3, text: "", pages: [] }),
    "vision"
  );
});

test("parseCoreMarkText keeps header fields", () => {
  const parsed = parseCoreMarkText(`100001 100 1000001 1
EXAMPLE MART 100001 EXAMPLE SUPPLY LLC EXAMPLE MART DI
TAX ID 000000001
NET 4 DAYS
100002 01111111111 1 BX SAMPLE COOKIE 8/2.0 Z 1.00 10.0 8.00 4.00 4.00 T
`);
  assert.equal(parsed.invoice_number, "1000001");
  assert.equal(parsed.items.length, 1);
});

test.after(async () => {
  await pool.end();
});
