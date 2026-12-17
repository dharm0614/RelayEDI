import test from "node:test";
import assert from "node:assert/strict";
import { extractPrintedBarcode, stripPrintedBarcode } from "../lib/gtin.js";
import { query } from "../lib/db.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { invalidateProductCache, matchInvoiceItems } from "../services/upcMatcher.js";

test("extractPrintedBarcode reads hyphenated UPC-A from Pepsi descriptions", () => {
  assert.equal(extractPrintedBarcode("SAMPLE COLA 0-11111-11111-0 12OZ"), "011111111110");
  assert.equal(extractPrintedBarcode("SAMPLE WATER 0-22222-22222-0 12OZ"), "022222222220");
  assert.equal(extractPrintedBarcode("SAMPLE JUICE 0-33333-33333-0 12OZ"), "033333333330");
  assert.equal(extractPrintedBarcode("SAMPLE TEA 0-44444-44444-0 12OZ"), "044444444440");
  assert.equal(extractPrintedBarcode("SAMPLE WATER 0 22222 22222 0 12OZ"), "022222222220");
});

test("extractPrintedBarcode does not invent a code from pack or size text", () => {
  assert.equal(extractPrintedBarcode("JUMEX LATA MANGO 12X16.9oz"), null);
  assert.equal(extractPrintedBarcode("PEPSI COLA 24X12 OZ"), null);
  assert.equal(extractPrintedBarcode("SAMPLE WATER 12OZ"), null);
});

test("extractPrintedBarcode keeps a compact Mexican EAN even when the check digit fails", () => {
  assert.equal(
    extractPrintedBarcode("611041 ZAMBOS CEVICHE 24/5.46 OZ (155 GR) 7500894811041"),
    "7500894811041"
  );
});

test("invoice lines with a printed UPC keep that UPC even without a catalog hit", async () => {
  invalidateProductCache();
  const lines = [
    { item_name: "SAMPLE WATER 0-22222-22222-0 12OZ" },
    { item_name: "SAMPLE TEA 0-44444-44444-0 12OZ" },
  ];
  const matched = await matchInvoiceItems(lines, { liveRemote: false });
  assert.equal(matched[0].match.upc, "022222222220");
  assert.equal(matched[1].match.upc, "044444444440");
  assert.match(matched[0].match.match_method, /upc_exact|printed_upc|go_upc/);
  assert.match(matched[1].match.match_method, /upc_exact|printed_upc|go_upc/);
  assert.equal(matched[0].match.match_method === "none", false);
  assert.ok(!(matched[0].match.candidates || []).some((row) => /chewy mint/i.test(row.item_name || "")));
  const saved = (
    await query(`SELECT upc, source FROM upc_database WHERE upc IN ($1,$2) ORDER BY upc`, [
      "022222222220",
      "044444444440",
    ])
  ).rows;
  assert.equal(saved.length, 2);
});

test("stripPrintedBarcode leaves the product wording for aliases", () => {
  assert.equal(
    stripPrintedBarcode("SAMPLE WATER 0-22222-22222-0 12OZ"),
    "SAMPLE WATER 12OZ"
  );
});

test("a printed barcode is stored and reused without a live lookup", async () => {
  const stamp = String(Date.now()).slice(-5);
  const grouped = `0-84726-${stamp}-8`;
  const firstName = `STOR TEST FRAP ${stamp} ${grouped} 13.7OZ NR 1/12`;
  const laterName = `STOR TEST FRAP ${stamp} 13.7OZ NR 1/12`;
  const digits = extractPrintedBarcode(firstName);
  assert.ok(digits);
  invalidateProductCache();
  const first = await matchInvoiceItems([{ item_name: firstName }], { liveRemote: false });
  assert.equal(first[0].match.upc, digits);
  const catalog = (await query(`SELECT upc, source FROM upc_database WHERE upc = $1`, [digits])).rows[0];
  assert.equal(catalog?.upc, digits);
  const alias = (
    await query(`SELECT upc FROM upc_name_aliases WHERE name_normalized = $1 AND upc = $2`, [
      normalizeName(laterName),
      digits,
    ])
  ).rows[0];
  assert.equal(alias?.upc, digits);
  const second = await matchInvoiceItems([{ item_name: laterName }], { liveRemote: false });
  assert.equal(second[0].match.upc, digits);
  await query(`DELETE FROM upc_name_aliases WHERE upc = $1`, [digits]);
  await query(`DELETE FROM upc_database WHERE upc = $1 AND source = 'invoice_print'`, [digits]);
});
