import test from "node:test";
import assert from "node:assert/strict";
import { abcFilename, buildAbcFile } from "../services/abcExport.js";

test("ABC export writes units_per_case into the pack/unit column", () => {
  const abc = buildAbcFile(
    {
      invoice: { id: 32, invoice_number: "1000002", invoice_date: "2026-01-15", supplier_name: "PEPSI" },
      items: [
        {
          item_name: "EXAMPLE COLA 20OZ",
          matched_upc: "012345000001",
          units_per_case: 24,
          case_quantity: 1,
          case_cost: 10,
        },
        {
          item_name: "EXAMPLE WATER 12OZ",
          matched_upc: "012345000002",
          units_per_case: 12,
          case_quantity: 1,
          case_cost: 5,
        },
      ],
    },
    { vendorTag: "PEPSI", storeRef: "000001" }
  );
  const lines = abc.trimEnd().split("\r\n");
  assert.equal(lines[0], "APEPSI 1000002   0115260000001500000001");
  assert.equal(lines[1].length, 76);
  assert.equal(lines[2].length, 76);
  assert.equal(lines[1].slice(51, 58), "0000240");
  assert.equal(lines[2].slice(51, 58), "0000120");
});

test("ABC export writes suggested retail only when invoice carried it", () => {
  const abc = buildAbcFile(
    {
      invoice: { id: 1, invoice_number: "1", invoice_date: "2026-01-15", supplier_name: "CMARK" },
      items: [
        {
          item_name: "HAS RETAIL",
          matched_upc: "099999000001",
          units_per_case: 8,
          case_quantity: 1,
          case_cost: 8,
          suggested_retail_price: 1.5,
        },
        {
          item_name: "NO RETAIL",
          matched_upc: "099999000002",
          units_per_case: 12,
          case_quantity: 1,
          case_cost: 9,
        },
      ],
    },
    { vendorTag: "CMARK" }
  );
  const [, withRetail, withoutRetail] = abc.trimEnd().split("\r\n");
  assert.equal(withRetail.slice(62, 67), "00150");
  assert.equal(withoutRetail.slice(62, 67), "00000");
});

test("website EDI download and email use the ABC store-file name", () => {
  assert.equal(abcFilename({ invoice_number: "1000002" }), "invoice-1000002.abc");
  assert.doesNotMatch(abcFilename({ invoice_number: "1000002" }), /\.edi$/);
});
