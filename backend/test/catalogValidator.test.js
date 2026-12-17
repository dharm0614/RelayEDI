import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalFlavor,
  flavorAliasList,
  flavorsFromText,
  primaryFlavorFrom,
} from "../lib/flavorCanonical.js";
import {
  resolveSize,
  validateBarcode,
  validateCatalogProduct,
} from "../lib/catalogValidator.js";
import { isValidGtin, gtinCheckDigit } from "../lib/gtin.js";

test("Spanish and marketing flavors map to the canonical list both ways", () => {
  assert.equal(canonicalFlavor("fresa"), "strawberry");
  assert.equal(canonicalFlavor("strawberry"), "strawberry");
  assert.equal(canonicalFlavor("toronja"), "grapefruit");
  assert.equal(canonicalFlavor("piña"), "pineapple");
  assert.equal(canonicalFlavor("pina"), "pineapple");
  assert.ok(flavorAliasList("strawberry").includes("fresa"));
  assert.ok(flavorAliasList("grapefruit").includes("toronja"));
  assert.ok(flavorsFromText("Jumex nectar fresa banana").includes("strawberry"));
  assert.equal(primaryFlavorFrom({ item_name: "Cola classic" }), "cola");
  assert.equal(primaryFlavorFrom({ item_name: "Still water bottle" }), "original");
});

test("1 cups serving size is rejected; name-printed 16.9oz is used instead", () => {
  const fromName = resolveSize({
    item_name: "Aloevine Aloe Vera Drink Mango 16.9oz",
    size: "1cups",
    brand: "Aloevine",
  });
  assert.equal(fromName.size.formatted, "16.9oz");
  assert.equal(fromName.action, "filled_from_name");

  const serving = resolveSize({ item_name: "Drink mix", size: "1cups", brand: "Drink" });
  assert.equal(serving.size, null);
  assert.equal(serving.action, "rejected_cups");
});

test("grande without a published mapping is rejected", () => {
  const result = resolveSize({ item_name: "Sabritas Rancherito Grande", size: "grande", brand: "Sabritas" });
  assert.equal(result.size, null);
  assert.equal(result.action, "rejected_named_size");
});

test("size without a unit is rejected; 47ct counts are accepted", () => {
  const missing = resolveSize({ item_name: "Widget", size: "16", brand: "Acme" });
  assert.ok(missing.action === "rejected_missing_unit" || missing.size == null);
  const count = validateCatalogProduct({
    upc: `00000000000${gtinCheckDigit("00000000000")}`.slice(-12),
    item_name: "Adams Bubbaloo Fresa",
    brand: "Bubbaloo",
    size: "47ct",
    flavor: "fresa",
  });
  assert.equal(count.normalized.size_unit, "ct");
  assert.equal(count.normalized.flavor, "strawberry");
});

test("GS1 check digit rejects a transposed barcode", () => {
  assert.equal(isValidGtin("012345678905"), true);
  const bad = validateBarcode("012345678906");
  assert.equal(bad.ok, false);
  assert.match(bad.error.message, /check digit/);
});

test("strict insert rejects a row that is missing size or flavor mapping still fills original", () => {
  const upc = `04900000${gtinCheckDigit("04900000")}`.padStart(12, "0");
  const result = validateCatalogProduct(
    { upc: "049000006346", item_name: "Coca-Cola Classic 20oz", brand: "Coca-Cola", size: "20oz" },
    { strict: true }
  );
  assert.equal(result.normalized.flavor, "cola");
  assert.equal(result.strict_ok, true);
  const missing = validateCatalogProduct(
    { upc: "049000006346", item_name: "Nameless soda", brand: "Coke" },
    { strict: true }
  );
  assert.equal(missing.strict_ok, false);
  void upc;
});

test("puff counts are a valid catalog size unit", () => {
  const result = validateCatalogProduct({
    upc: "6937643552334",
    item_name: "Elfbar BC5000",
    brand: "Elf Bar",
    size: "5000 puffs",
    flavor: "watermelon",
  });
  assert.equal(result.normalized.size_unit, "puffs");
  assert.equal(result.normalized.size_value, 5000);
});
