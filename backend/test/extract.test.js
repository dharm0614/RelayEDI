import test from "node:test";
import assert from "node:assert/strict";
import { parseExtractionJson, parseInvoiceDate } from "../services/claudeVision.js";
import { publicItem, publicInvoice, publicInvoiceSummary } from "../services/invoicePresenter.js";
import { buildInvoiceCsv } from "../services/csvExport.js";

test("parses full invoice JSON including supplier header and totals", () => {
  const parsed = parseExtractionJson(`{
    "supplier_name": "JUMEX",
    "supplier_address": "Av. Industria 100, CDMX",
    "invoice_number": "F-8891",
    "invoice_date": "2024-10-02",
    "po_number": "PO-12",
    "payment_terms": "Net 30",
    "subtotal": 100,
    "tax_amount": 16,
    "total_amount": 116,
    "items": [
      {"item_name": "Jumex Mango 1L", "size": "1L", "quantity": 3, "bulk_format": "12x3", "unit_price": 13, "extended_price": 39, "unit_of_measure": "case", "tax": 2.4}
    ]
  }`);
  assert.equal(parsed.supplier_name, "JUMEX");
  assert.equal(parsed.po_number, "PO-12");
  assert.equal(parsed.items[0].unit_of_measure, "case");
  assert.equal(parsed.items[0].bulk_format, "12x3");
  assert.equal(parsed.items[0].extended_price, 39);
  assert.equal(parsed.items[0].size, "1L");
  assert.equal(parsed.total_amount, 116);
});

test("public item omits match_score", () => {
  const item = publicItem({
    id: 9,
    item_name: "Coca-Cola 20oz",
    matched_upc: "049000006346",
    match_score: 0.95,
    category: "Beverages",
    quantity: 24,
    unit_of_measure: "case",
    unit_price: 0.85,
    extended_price: 20.4,
    tax_amount: 1.63,
  });
  assert.equal(item.product_name, "Coca-Cola 20oz");
  assert.equal(item.tax, 1.63);
  assert.equal("match_score" in item, false);
});

test("public item does not tell the store size is missing from the database", () => {
  const item = publicItem({
    id: 11,
    item_name: "JUMEX LATA MANGO 12X16.9oz",
    match_candidates: [
      { upc: "000000000001", item_name: "Jumex mango", confidence: 1, note: "Size not in database" },
      { upc: "072878122504", item_name: "Jumex Mango Nectar", size: "11.3oz", note: "Catalog size is 11.3oz, invoice says 16.9oz" },
    ],
  });
  assert.equal(item.candidates[0].note, null);
  assert.match(item.candidates[1].note, /Catalog size is 11\.3oz/);
});

test("public item fills a zero per-unit price from case cost", () => {
  const item = publicItem({
    id: 10,
    item_name: "JUMEX LATA MANGO",
    product_size: "11.3oz",
    quantity: 1,
    units_per_case: 1,
    case_cost: 8.00,
    per_unit_price: 0,
    extended_price: 8.00,
  });
  assert.equal(item.per_unit_price, 8.00);
  assert.equal(item.product_size, "11.3oz");
});

test("public invoice uses supplier_name and hides scores", () => {
  const invoice = publicInvoice(
    { id: 1, supplier: "Old", supplier_name: "ABC BEVERAGE WHOLESALE", subtotal: 10, tax_amount: 1, total_amount: 11 },
    [{ id: 2, item_name: "Coke", match_score: 0.1, quantity: 1, unit_price: 1, extended_price: 1 }]
  );
  assert.equal(invoice.supplier_name, "ABC BEVERAGE WHOLESALE");
  assert.equal("match_rate" in invoice, false);
  assert.equal("match_score" in invoice.items[0], false);
});

test("normalizes invoice dates and ignores unreadable values", () => {
  assert.equal(parseInvoiceDate("2024-10-02"), "2024-10-02");
  assert.equal(parseInvoiceDate("2024-10-02T15:04:05.000Z"), "2024-10-02");
  assert.equal(parseInvoiceDate("not a date"), null);
});

test("invoice list summary hides items JSON and match scores", () => {
  const row = publicInvoiceSummary({
    id: 3,
    store_name: "Main Store",
    supplier_name: "JUMEX",
    item_count: 4,
    match_rate: 0,
    items: [{ item_name: "Mango", match_score: 0.2, confidence: 0 }],
  });
  assert.equal(row.supplier_name, "JUMEX");
  assert.equal(row.store_name, "Main Store");
  assert.equal(row.item_count, 4);
  assert.ok(!("items" in row));
  assert.ok(!("match_rate" in row));
});

test("invoice CSV includes header fields and no confidence column", () => {
  const csv = buildInvoiceCsv(
    {
      supplier_name: "ABC BEVERAGE WHOLESALE",
      invoice_number: "INV-2024-10234",
      invoice_date: "2024-10-02",
      po_number: "PO-98765",
      payment_terms: "Net 30",
    },
    [
      {
        item_name: "Coca-Cola 20oz",
        product_size: "20oz",
        matched_upc: "5000112548995",
        quantity: 5,
        case_quantity: 5,
        units_per_case: 24,
        case_cost: 15,
        per_unit_price: 0.625,
        total_units: 120,
        bulk_format: "24x5",
        unit_of_measure: "case",
        unit_price: 15,
        extended_price: 75,
        category: "Beverages",
        tax_amount: 1.63,
      },
    ]
  );
  assert.match(csv, /product_name,size,upc,bulk_format,quantity_of_cases,units_per_case,case_cost,per_unit_price/);
  assert.ok(!csv.includes("confidence"));
  assert.ok(!csv.includes("match_score"));
  assert.match(csv, /ABC BEVERAGE WHOLESALE,INV-2024-10234,2024-10-02,PO-98765,Net 30,Coca-Cola 20oz,20oz,5000112548995,24x5,5,24,15.00,0.6250/);
});

test("fills pack size and units when the model leaves them off the JSON", () => {
  const parsed = parseExtractionJson(`{
    "supplier_name": "Mexico Central Foods",
    "items": [
      {"item_name": "JUMEX LATA MANGO 12X16.9oz", "quantity": 1, "unit_price": 8.00, "extended_price": 8.00, "sku": "072878122504"}
    ]
  }`);
  assert.equal(parsed.items[0].size, "16.9oz");
  assert.equal(parsed.items[0].units_per_case, 12);
  assert.equal(parsed.items[0].bulk_format, "12x16.9oz");
  assert.equal(parsed.items[0].upc, "072878122504");
});

test("pulls Pepsi-style grouped UPCs out of the product name", () => {
  const parsed = parseExtractionJson(`{
    "supplier_name": "PEPSI BEVERAGES COMPANY",
    "items": [
      {"item_name": "SAMPLE COLA 0-11111-11111-0 12OZ", "quantity": 1, "unit_price": 6.5, "extended_price": 6.5},
      {"item_name": "SAMPLE WATER 0-22222-22222-0 12OZ", "quantity": 1, "unit_price": 6.5, "extended_price": 6.5},
      {"item_name": "SAMPLE JUICE 0-33333-33333-0 12OZ", "quantity": 1, "unit_price": 6.5, "extended_price": 6.5},
      {"item_name": "SAMPLE TEA 0-44444-44444-0 12OZ", "quantity": 1, "unit_price": 7, "extended_price": 7}
    ]
  }`);
  assert.equal(parsed.items[0].upc, "011111111110");
  assert.equal(parsed.items[1].upc, "022222222220");
  assert.equal(parsed.items[2].upc, "033333333330");
  assert.equal(parsed.items[3].upc, "044444444440");
  assert.equal(parsed.items[0].size, "12oz");
});

test("clips long extracted strings so varchar columns do not reject the upload", async () => {
  const { clipText } = await import("../utils/text.js");
  assert.equal(clipText(null, 100), null);
  assert.equal(clipText("Net 30", 100), "Net 30");
  assert.equal(clipText("x".repeat(140), 100).length, 100);
});

test("PDF extract failures do not tell the store to take a clearer photo", async () => {
  const { EXTRACT_FAILED_PDF_MESSAGE, EXTRACT_SCANNED_PDF_MESSAGE, userVisibleExtractError } = await import(
    "../utils/extractErrors.js"
  );
  const parseFail = new Error("Failed to parse invoice extraction: No JSON object");
  parseFail.isPdf = true;
  assert.equal(userVisibleExtractError(parseFail), EXTRACT_FAILED_PDF_MESSAGE);
  assert.equal(userVisibleExtractError(new Error(EXTRACT_SCANNED_PDF_MESSAGE)), EXTRACT_SCANNED_PDF_MESSAGE);
});

test("timeout and abort errors never reach the store as raw abort text", async () => {
  const { EXTRACT_BUSY_MESSAGE, EXTRACT_TIMEOUT_MESSAGE, userVisibleExtractError } = await import(
    "../utils/extractErrors.js"
  );
  const abort = new Error("The operation was aborted due to timeout");
  abort.name = "TimeoutError";
  assert.equal(userVisibleExtractError(abort), EXTRACT_TIMEOUT_MESSAGE);
  assert.equal(userVisibleExtractError("The operation was aborted."), EXTRACT_TIMEOUT_MESSAGE);
  const busy = new Error("Invoice extraction failed (429): rate limited");
  busy.status = 429;
  assert.equal(userVisibleExtractError(busy), EXTRACT_BUSY_MESSAGE);
  const invoice = publicInvoice({ id: 1, processing_error: "The operation was aborted due to timeout" }, []);
  assert.equal(invoice.processing_error, EXTRACT_TIMEOUT_MESSAGE);
  assert.doesNotMatch(invoice.processing_error, /aborted due to timeout/i);
});

test("timeouts are not retried so a slow page does not wait through multiple 90s attempts", async () => {
  const { isRetryableExtractError } = await import("../utils/extractErrors.js");
  const abort = new Error("The operation was aborted due to timeout");
  abort.name = "TimeoutError";
  assert.equal(isRetryableExtractError(abort), false);
  assert.equal(isRetryableExtractError({ status: 429, message: "rate limit" }), true);
  assert.equal(isRetryableExtractError({ status: 529, message: "overloaded" }), true);
});

test("invoice status polling is not counted toward the IP rate limit", async () => {
  const { skipIpRateLimit } = await import("../middleware/rateLimit.js");
  assert.equal(skipIpRateLimit({ method: "GET", path: "/api/v1/orgs/1/invoices" }), true);
  assert.equal(skipIpRateLimit({ method: "HEAD", path: "/api/v1/orgs/1/stores/2/invoices/3" }), true);
  assert.equal(skipIpRateLimit({ method: "GET", path: "/health" }), true);
  assert.equal(skipIpRateLimit({ method: "POST", path: "/api/v1/orgs/1/stores/2/invoices" }), false);
});

test("gap-fill jobs sit on a separate queue behind invoice reads", async () => {
  const { GAP_QUEUE_KEY, JOB_QUEUE_KEY, jobQueueKey } = await import("../services/cacheService.js");
  assert.equal(jobQueueKey({ type: "gap_fill" }), GAP_QUEUE_KEY);
  assert.equal(jobQueueKey({ type: "gap_aggregate" }), GAP_QUEUE_KEY);
  assert.equal(jobQueueKey({ type: "process_invoice" }), JOB_QUEUE_KEY);
});
