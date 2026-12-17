import test from "node:test";
import assert from "node:assert/strict";
import { amountN2, buildEdi810, ediFilename, generateEDI810, productIdQualifier, REQUIRED_EDI_FIELDS, OCR_EDI_OMITTED_FIELDS } from "../services/edi810.js";
import { query } from "../lib/db.js";

const NOW = new Date("2026-08-25T14:22:00Z");

function sample(extra = {}) {
  return buildEdi810(
    {
      invoice: {
        id: 42,
        supplier_name: "PEPSI BEVERAGES COMPANY",
        supplier_address: "1 Pepsi Way",
        invoice_number: "2000001",
        invoice_date: "2026-08-20",
        po_number: "PO-12",
        payment_terms: "Net 30",
        total_amount: 1234.56,
      },
      store: { name: "Ridgeway Market", address: "100 Main St" },
      items: [
        {
          item_name: "JUMEX LATA MANGO 12X16.9oz",
          case_quantity: 4,
          case_cost: 24.99,
          matched_upc: "072878122504",
        },
        {
          item_name: "SAMPLE SODA 12OZ",
          quantity_of_cases: 2,
          unit_price: 6.5,
          matched_upc: "022222222220",
          sku: "SODA-12",
        },
        {
          item_name: "AMP 365 ENERGY DRINK PLASTICA 12/500ml (LIMON)",
          case_quantity: 1,
          case_cost: 7.00,
        },
      ],
    },
    { now: NOW, sender: "INVOICEOCR", receiver: "MODISOFT", usage: "T", ...extra }
  );
}

test("EDI 810 includes envelope, invoice header, parties, lines, and trailers", () => {
  const edi = sample();
  assert.match(edi, /^ISA\*/);
  assert.match(edi, /\r\n$/);
  for (const tag of ["ISA", "GS", "ST", "BIG", "N1", "IT1", "PID", "TDS", "CTT", "SE", "GE", "IEA"]) {
    assert.match(edi, new RegExp(`(?:^|\\r\\n)${tag}\\*`));
  }
  assert.match(edi, /\*IN\*/);
  assert.match(edi, /ST\*810\*0001~/);
  assert.match(edi, /BIG\*20260820\*2000001\*\*PO-12~/);
  assert.match(edi, /REF\*PO\*PO-12~/);
  assert.match(edi, /N1\*SU\*PEPSI BEVERAGES COMPANY~/);
  assert.match(edi, /N1\*BT\*Ridgeway Market~/);
  assert.match(edi, /N1\*ST\*Ridgeway Market~/);
  assert.doesNotMatch(edi, /N1\*BI\*/);
  assert.doesNotMatch(edi, /N1\*SH\*/);
  assert.match(edi, /DTM\*003\*20260820~/);
  assert.match(edi, /ITD\*01\*3\*\*\*\*\*30~/);
  assert.match(edi, /IT1\*1\*4\*CA\*24\.99\*\*UA\*072878122504~/);
  assert.match(edi, /PID\*F\*\*\*\*JUMEX LATA MANGO 12X16.9oz~/);
  assert.match(edi, /IT1\*2\*2\*CA\*6\.50\*\*UA\*022222222220\*VN\*SODA-12~/);
  assert.match(edi, /IT1\*3\*1\*CA\*7\.00~/);
  assert.match(edi, /PID\*F\*\*\*\*AMP 365 ENERGY DRINK PLASTICA 12\/500ml \(LIMON\)~/);
  assert.match(edi, /TDS\*123456~/);
  assert.doesNotMatch(edi, /TDS\*1234\.56~/);
  assert.match(edi, /CTT\*3\*7~/);
  assert.match(edi, /GE\*1\*42~/);
  assert.match(edi, /IEA\*1\*000000042~/);
});

test("EDI 810 does not carry distributor suggested retail", () => {
  assert.equal(REQUIRED_EDI_FIELDS.includes("retail_price"), false);
  assert.ok(OCR_EDI_OMITTED_FIELDS.includes("retail_price"));
  const edi = sample();
  assert.doesNotMatch(edi, /IT1\*.*\*9\.99/);
});

test("ISA sender and receiver IDs are padded to 15 characters", () => {
  const isa = sample().split("~\r\n")[0];
  const parts = isa.split("*");
  assert.equal(parts[0], "ISA");
  assert.equal(parts[6].length, 15);
  assert.equal(parts[8].length, 15);
  assert.equal(parts[6].trim(), "INVOICEOCR");
  assert.equal(parts[8].trim(), "MODISOFT");
  assert.equal(parts[15], "T");
  assert.equal(parts[16], ":");
});

test("ISA usage is P in production unless EDI_USAGE_INDICATOR overrides", () => {
  const production = buildEdi810(
    { invoice: { id: 1, invoice_number: "1", invoice_date: "2026-08-20" }, items: [] },
    { now: NOW, usage: "P" }
  );
  assert.match(production.split("~\r\n")[0], /\*P\*:\s*$/);
  const testFlag = sample({ usage: "T" });
  assert.match(testFlag.split("~\r\n")[0], /\*T\*:\s*$/);
});

test("SE counts segments from ST through SE", () => {
  const edi = sample();
  const lines = edi
    .trim()
    .split("~\r\n")
    .map((line) => line.replace(/~$/, ""));
  const st = lines.findIndex((line) => line.startsWith("ST*"));
  const se = lines.findIndex((line) => line.startsWith("SE*"));
  const counted = se - st + 1;
  const seCount = Number(lines[se].split("*")[1]);
  assert.equal(seCount, counted);
});

test("product ID qualifiers follow GS1 length", () => {
  assert.equal(productIdQualifier("072878122504", "CA"), "UA");
  assert.equal(productIdQualifier("022222222220", "EA"), "UP");
  assert.equal(productIdQualifier("7501011154865"), "EN");
  assert.equal(productIdQualifier("00012345678905"), "UK");
  assert.equal(amountN2(200), "20000");
  assert.equal(amountN2(1234.56), "123456");
  assert.equal(amountN2(0), "0");
});

test("EAN-13 Mexican GTINs use EN and unmatched lines still emit IT1 plus PID", () => {
  const edi = buildEdi810(
    {
      invoice: { id: 9, invoice_number: "2000002", invoice_date: "2026-08-21", total_amount: 12.00 },
      items: [
        { item_name: "TOPOCHICO 24X12 OZ vidrio", case_quantity: 1, case_cost: 12.00, matched_upc: "7501011154865" },
      ],
      store: { name: "Ridgeway Market" },
    },
    { now: NOW, usage: "T" }
  );
  assert.match(edi, /IT1\*1\*1\*CA\*12\.00\*\*EN\*7501011154865~/);
  assert.match(edi, /PID\*F\*\*\*\*TOPOCHICO 24X12 OZ vidrio~/);
  assert.match(edi, /TDS\*1200~/);
});

test("ediFilename uses the invoice number", () => {
  assert.equal(ediFilename({ id: 9, invoice_number: "2000001" }), "invoice-2000001.edi");
});

test("generateEDI810 builds a file from a stored invoice", async (t) => {
  if (!process.env.DATABASE_URL) {
    t.skip("DATABASE_URL is not set");
    return;
  }
  const row = (await query(`SELECT id FROM invoices ORDER BY id DESC LIMIT 1`)).rows[0];
  if (!row) {
    t.skip("no invoices in this database");
    return;
  }
  const result = await generateEDI810(row.id);
  assert.match(result.edi, /ST\*810\*/);
  assert.match(result.edi, /TDS\*/);
  assert.match(result.filename, /^invoice-/);
  assert.equal(result.invoice.id, row.id);
  const it1 = result.edi.split("~\r\n").filter((line) => line.startsWith("IT1*"));
  const items = (await query(`SELECT COUNT(*)::int AS n FROM invoice_items WHERE invoice_id = $1`, [row.id])).rows[0]
    .n;
  assert.equal(it1.length, items);
  const pid = result.edi.split("~\r\n").filter((line) => line.startsWith("PID*"));
  assert.equal(pid.length, items);
  assert.match(result.edi, /TDS\*\d+~/);
  assert.doesNotMatch(result.edi, /TDS\*\d+\.\d+~/);
});
