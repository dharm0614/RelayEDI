import test from "node:test";
import assert from "node:assert/strict";
import {
  parseBulkFormat,
  calculatePricing,
  parseAndCalculatePricing,
  formatPricingDisplay,
} from "../services/bulkPricingService.js";
import { parseExtractionJson } from "../services/claudeVision.js";
import { publicItem } from "../services/invoicePresenter.js";
import { buildInvoiceCsv } from "../services/csvExport.js";

test("parses 7x as 7 cases with units left for the catalog", () => {
  const parsed = parseBulkFormat("7x");
  assert.equal(parsed.case_quantity, 7);
  assert.equal(parsed.units_per_case, null);
  assert.equal(parsed.bulk_format, "7x");
});

test("parses 7x12 as 7 cases of 12 units", () => {
  const parsed = parseBulkFormat("Jumex Mango 7x12");
  assert.equal(parsed.case_quantity, 7);
  assert.equal(parsed.units_per_case, 12);
});

test("parses 5x24 as 5 cases of 24 units", () => {
  const parsed = parseBulkFormat("5x24");
  assert.equal(parsed.case_quantity, 5);
  assert.equal(parsed.units_per_case, 24);
});

test("12X16.9oz is 12 units of 16.9oz, not 12 cases", () => {
  const parsed = parseBulkFormat("JUMEX LATA MANGO 12X16.9oz");
  assert.equal(parsed.units_per_case, 12);
  assert.equal(parsed.case_quantity, null);
  assert.equal(parsed.size, "16.9oz");
  assert.equal(parsed.pack_with_size, true);
});

test("Mexico Central Foods Jumex line is 1 case of 12 at $8.00", async () => {
  const priced = await parseAndCalculatePricing({
    productName: "JUMEX LATA MANGO 12X16.9oz",
    quantity: 1,
    totalPrice: 8.00,
    catalog: { units_per_package: 24, size: "11.3oz" },
  });
  assert.equal(priced.quantity_of_cases, 1);
  assert.equal(priced.units_per_case, 12);
  assert.equal(priced.case_cost, 8.00);
  assert.equal(priced.per_unit_price, 0.6667);
  assert.equal(priced.total_units, 12);
});

test("Jumex 7 cases at $99.99 uses catalog 12-pack", async () => {
  const priced = await parseAndCalculatePricing({
    productName: "Jumex Mango 1L",
    bulkFormat: "7x",
    totalPrice: 99.99,
    matchedUpc: "072878122504",
    catalog: { units_per_package: 12 },
  });
  assert.equal(priced.quantity_of_cases, 7);
  assert.equal(priced.units_per_case, 12);
  assert.equal(priced.case_cost, 14.28);
  assert.equal(priced.per_unit_price, 1.19);
  assert.equal(priced.total_units, 84);
  assert.equal(priced.extended_price, 99.99);
  assert.equal(priced.pricing_source, "database");
  assert.match(priced.display_string, /7 cases × 12 units\/case = 84/);
  assert.notEqual(priced.per_unit_price, 0);
});

test("Coca-Cola 5x24 at $75 is $15/case and $0.625/unit", async () => {
  const priced = await parseAndCalculatePricing({
    productName: "Coca-Cola 20oz",
    bulkFormat: "5x24",
    totalPrice: 75,
    catalog: { units_per_package: 24 },
  });
  assert.equal(priced.quantity_of_cases, 5);
  assert.equal(priced.units_per_case, 24);
  assert.equal(priced.case_cost, 15);
  assert.equal(priced.per_unit_price, 0.625);
  assert.equal(priced.total_units, 120);
});

test("unknown single unit has no zero prices", async () => {
  const priced = await parseAndCalculatePricing({
    productName: "Unknown Brand",
    bulkFormat: "",
    totalPrice: 5,
    quantity: 1,
    catalog: null,
  });
  assert.equal(priced.quantity_of_cases, 1);
  assert.equal(priced.units_per_case, 1);
  assert.equal(priced.case_cost, 5);
  assert.equal(priced.per_unit_price, 5);
  assert.equal(priced.total_units, 1);
});

test("7x12 without a catalog still calculates from the line total", async () => {
  const priced = await parseAndCalculatePricing({
    productName: "Jumex Fresa",
    bulkFormat: "7x12",
    totalPrice: 99.99,
    catalog: null,
  });
  assert.equal(priced.case_quantity, 7);
  assert.equal(priced.units_per_case, 12);
  assert.equal(priced.case_cost, 14.28);
  assert.equal(priced.per_unit_price, 1.19);
  assert.equal(priced.pricing_source, "regex");
});

test("explicit extracted units beat noisy price text in the product name", async () => {
  const priced = await parseAndCalculatePricing({
    productName: "BIG DUKE CHEW TOBACCO @$1.99 PKT 12",
    bulkFormat: "12",
    totalPrice: 34.14,
    quantity: 2,
    unitPrice: 17.07,
    unitOfMeasure: "CT",
    extractedUnitsPerCase: 12,
    catalog: null,
  });
  assert.equal(priced.case_quantity, 2);
  assert.equal(priced.units_per_case, 12);
  assert.equal(priced.case_cost, 17.07);
  assert.equal(priced.per_unit_price, 1.4225);
  assert.equal(priced.pricing_source, "line");
});

test("calculatePricing never keeps a zero unit price when a line total exists", () => {
  const priced = calculatePricing({ unitsPerCase: 12, caseQuantity: 7, totalPrice: 99.99 });
  assert.equal(priced.case_cost, 14.28);
  assert.equal(priced.per_unit_price, 1.19);
  assert.equal(priced.bulk_format, "7x12");
});

test("display string spells out cases and units", () => {
  const text = formatPricingDisplay({
    case_quantity: 7,
    units_per_case: 12,
    per_unit_price: 1.19,
    total_units: 84,
  });
  assert.equal(text, "7 cases × 12 units/case = 84 total @ $1.19/unit");
});

test("extraction keeps bulk_format on line items", () => {
  const parsed = parseExtractionJson(`{
    "supplier_name": "ABC",
    "items": [{"item_name": "Coca-Cola 20oz", "quantity": 5, "bulk_format": "5x24", "extended_price": 75}]
  }`);
  assert.equal(parsed.items[0].bulk_format, "5x24");
});

test("public item exposes case pricing and a display string", () => {
  const item = publicItem({
    id: 1,
    item_name: "Jumex Mango 1L",
    matched_upc: "072878122504",
    match_score: 0.95,
    category: "Beverages",
    quantity: 7,
    case_quantity: 7,
    units_per_case: 12,
    case_cost: 14.28,
    per_unit_price: 1.19,
    total_units: 84,
    extended_price: 99.99,
    bulk_format: "7x12",
    pricing_source: "database",
  });
  assert.equal(item.quantity_of_cases, 7);
  assert.equal(item.units_per_case, 12);
  assert.equal(item.per_unit_price, 1.19);
  assert.match(item.display_string, /7 cases × 12 units\/case = 84/);
  assert.equal("match_score" in item, false);
});

test("public item fills a missing per-unit price from case cost", () => {
  const item = publicItem({
    id: 2,
    item_name: "Jumex Mango 1L",
    quantity: 7,
    units_per_case: 12,
    case_cost: 14.28,
    per_unit_price: 0,
    extended_price: 99.99,
  });
  assert.equal(item.per_unit_price, 1.19);
  assert.equal(item.total_units, 84);
});

test("CSV includes bulk pricing columns", () => {
  const csv = buildInvoiceCsv(
    { supplier_name: "ABC Wholesale", invoice_number: "1", invoice_date: "2024-10-02" },
    [
      {
        item_name: "Coca-Cola 20oz",
        product_size: "20oz",
        matched_upc: "5000112548995",
        bulk_format: "5x24",
        case_quantity: 5,
        units_per_case: 24,
        case_cost: 15,
        per_unit_price: 0.625,
        total_units: 120,
        extended_price: 75,
        category: "Beverages",
      },
    ]
  );
  assert.match(csv, /product_name,size,upc,bulk_format,quantity_of_cases,units_per_case,case_cost,per_unit_price,total_units,extended_price,category,supplier/);
  assert.match(csv, /Coca-Cola 20oz,20oz,5000112548995,5x24,5,24,15.00,0.6250,120,75.00,Beverages,ABC Wholesale/);
});
