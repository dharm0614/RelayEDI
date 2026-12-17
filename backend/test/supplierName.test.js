import test from "node:test";
import assert from "node:assert/strict";
import {
  applySupplierGuard,
  isCustomerName,
  namesReferToSameParty,
  sanitizeSupplierName,
} from "../lib/supplierName.js";
import { parseExtractionJson } from "../services/claudeVision.js";

test("Example Mart is the store, not the distributor", () => {
  assert.equal(namesReferToSameParty("Example Mart", "example mart"), true);
  assert.equal(namesReferToSameParty("EXAMPLE MART", "Example Mart #12"), true);
  assert.equal(isCustomerName("EXAMPLE MART", { storeName: "Example Mart" }), true);
  assert.equal(
    sanitizeSupplierName("Example Mart", { storeName: "Example Mart" }),
    null
  );
});

test("keeps the real wholesaler when the store name is also on the page", () => {
  assert.equal(
    sanitizeSupplierName("CORE-MARK US, LLC", { storeName: "Example Mart" }),
    "CORE-MARK US, LLC"
  );
  assert.equal(
    sanitizeSupplierName("Mexico Central Foods", { storeName: "Example Mart" }),
    "Mexico Central Foods"
  );
});

test("recovers Core-Mark from the letterhead when OCR used the store as supplier", () => {
  assert.equal(
    sanitizeSupplierName("Example Mart", { storeName: "Example Mart" }, { address: "Core-Mark US, LLC\nTemple TX" }),
    "CORE-MARK US, LLC"
  );
});

test("applySupplierGuard strips store-name supplier from extraction JSON", () => {
  const guarded = applySupplierGuard(
    {
      supplier_name: "EXAMPLE MART",
      customer_name: "Example Mart",
      supplier_address: "Mexico Central Foods, Houston TX",
      items: [{ item_name: "Jumex Mango", supplier: "Example Mart" }],
    },
    { storeName: "Example Mart" }
  );
  assert.equal(guarded.supplier_name, "Mexico Central Foods");
  assert.equal(guarded.items[0].supplier, "Mexico Central Foods");
});

test("parseExtractionJson keeps customer_name separate from supplier_name", () => {
  const parsed = parseExtractionJson(`{
    "supplier_name": "CORE-MARK US, LLC",
    "customer_name": "Example Mart",
    "items": [{"item_name": "Coke 20oz", "quantity": 1, "unit_price": 1, "extended_price": 1}]
  }`);
  assert.equal(parsed.supplier_name, "CORE-MARK US, LLC");
  assert.equal(parsed.customer_name, "Example Mart");
});
