import test from "node:test";
import assert from "node:assert/strict";
import { upcFromBody, loadProfile } from "../parsers/abcReader.js";
import { serializeLine, REQUIRED_LINE_FIELDS, requiredLineFieldsFor } from "../parsers/abcSerializer.js";
import { validateInvoice } from "../core/validate.js";
import { CanonicalInvoice, LineItem, InvariantError, lineItemFrom } from "../core/canonicalInvoice.js";
import { dec, format, fromImplied, toImplied } from "../core/decimal.js";

test("implied-decimal fields round-trip without touching a float", () => {
  assert.equal(format(fromImplied("001059", 2)), "10.59");
  assert.equal(format(fromImplied("0000080", 1), 1), "8.0");
  assert.equal(format(fromImplied("00219", 2)), "2.19");
  assert.equal(toImplied(dec("10.59"), 2, 6), "001059");
  assert.equal(toImplied(dec("8"), 1, 7), "0000080");
  // The published Series2K sample carries a credit, so the total field is signed.
  assert.equal(format(fromImplied("-000000750", 2)), "-7.50");
});

test("the ABC body omits the check digit and the model restores it", () => {
  assert.equal(upcFromBody("01111111111"), "011111111110");
  assert.equal(upcFromBody("02222222222"), "022222222220");
});

test("retail_price is not required for OCR-sourced invoices", () => {
  assert.ok(REQUIRED_LINE_FIELDS.abc.includes("retail_price"));
  assert.equal(REQUIRED_LINE_FIELDS.ocr.includes("retail_price"), false);
  assert.deepEqual(requiredLineFieldsFor({ source: "ocr" }), REQUIRED_LINE_FIELDS.ocr);
  const line = lineItemFrom({
    upc: "099999000001",
    description: "SAMPLE SNACK CAKE",
    pack_size: "10",
    case_cost: "12.00",
    qty_cases: "1",
    retail_price: null,
    dept_code: "001",
  });
  const ocrInvoice = new CanonicalInvoice({
    invoice_number: "ocr-sample",
    source: "ocr",
    lines: [line],
  });
  const report = validateInvoice(ocrInvoice);
  assert.equal(report.errors.some((e) => e.code === "retail_missing"), false);

  const abcInvoice = new CanonicalInvoice({
    invoice_number: "abc-sample",
    source: "abc",
    lines: [line],
  });
  const abcReport = validateInvoice(abcInvoice);
  assert.ok(abcReport.errors.some((e) => e.code === "retail_missing"));
});

test("writer refuses absent retail with a non-zero department", () => {
  const profile = loadProfile();
  const illegal = lineItemFrom({
    upc: "099999000001",
    description: "SAMPLE SNACK CAKE",
    pack_size: "10",
    case_cost: "12.00",
    qty_cases: "1",
    retail_price: null,
    dept_code: "001",
  });
  assert.throws(() => serializeLine(illegal, profile), /00000 with a non-zero department/);
  const legal = lineItemFrom({
    upc: "099999000001",
    description: "SAMPLE SNACK CAKE",
    pack_size: "10",
    case_cost: "12.00",
    qty_cases: "1",
    retail_price: null,
    dept_code: "000",
  });
  const record = serializeLine(legal, profile);
  assert.equal(record.slice(62, 67), "00000");
  assert.equal(record.slice(67, 70), "000");
});

test("a line whose case cost contradicts unit cost x pack is rejected at construction", () => {
  assert.throws(
    () =>
      new LineItem({
        upc: "099999000001",
        description: "SAMPLE SNACK CAKE",
        pack_size: "10",
        unit_cost: "1.200",
        case_cost: "1.20",
        qty_cases: "1",
      }),
    InvariantError
  );
  const ok = lineItemFrom({
    upc: "099999000001",
    description: "SAMPLE SNACK CAKE",
    pack_size: "10",
    case_cost: "12.00",
    qty_cases: "1",
  });
  assert.equal(format(ok.unit_cost, 4), "1.2000");
  assert.equal(format(ok.extended), "12.00");
});
