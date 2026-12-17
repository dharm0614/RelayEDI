import test from "node:test";
import assert from "node:assert/strict";
import { extractSize, displayProductName, normalizeSizeValue, packagingHint, searchTokens, lookupCatalogSize, parsePackAndSize, resolveProductSize } from "../services/sizeExtractorService.js";
import { parseExtractionJson } from "../services/claudeVision.js";
import { publicItem } from "../services/invoicePresenter.js";
import { buildInvoiceCsv } from "../services/csvExport.js";

test("extracts common beverage sizes", () => {
  assert.equal(extractSize("Coca-Cola 20oz"), "20oz");
  assert.equal(extractSize("Jumex 1L"), "1L");
  assert.equal(extractSize("Water 500ml"), "500ml");
  assert.equal(extractSize("12 oz cans"), "12oz");
  assert.equal(extractSize("2L bottle"), "2L");
  assert.equal(extractSize("40oz"), "40oz");
  assert.equal(extractSize("64oz"), "64oz");
  assert.equal(extractSize("Amp Energy Active Lemonade 16 Fluid Ounce Can"), "16oz");
  assert.equal(extractSize("355ml"), "355ml");
  assert.equal(extractSize("473ml"), "473ml");
  assert.equal(extractSize("600ml"), "600ml");
  assert.equal(extractSize("750ml"), "750ml");
  assert.equal(extractSize("1000ml"), "1L");
  assert.equal(extractSize("1 gal"), "1gal");
  assert.equal(extractSize("12 OZA"), "12oz");
  assert.equal(extractSize("1 ONZ"), "1oz");
  assert.equal(extractSize("Elf Bar BC5000 5000 puffs"), "5000puffs");
});

test("extracts individual size from pack wording, not pack count", () => {
  assert.equal(extractSize("6-pack 20oz"), "20oz");
  assert.equal(extractSize("Beer 6-pack 12oz cans"), "12oz");
  assert.equal(extractSize("24x20oz case"), "20oz");
  assert.equal(extractSize("6x20oz"), "20oz");
  assert.equal(extractSize("24x5"), null);
  assert.equal(extractSize("JUMEX LATA MANGO 12X16.9oz"), "16.9oz");
  assert.equal(extractSize("JARRITO MANDARINA 24X13oz"), "13oz");
  assert.equal(extractSize("ALOEVINE SABOR PINA 20X500 ML"), "500ml");
  assert.equal(extractSize("ALOEVINE SABOR MANGO 20X500"), "500ml");
  assert.equal(extractSize("ALOEVINE SABOR MANGO 12X1.5LT"), "1.5L");
  assert.equal(extractSize("RAPTOR ENERGY DRINK PLASTIC 24/20oz"), "20oz");
  assert.equal(extractSize("ELECTROLIT BEBIDA MORA AZUL 12/625ml"), "625ml");
  assert.equal(extractSize("SPRITE MEXICANO 24X500 OZ MEDIO LITRO"), "500ml");
  assert.equal(extractSize("SODAS MIRINDA 24X500 ML MEDIO LITRO"), "500ml");
  assert.equal(extractSize("VOLT BLUE ENERGY BLUEBERRY 15X16 OZ"), "16oz");
  assert.equal(extractSize("Sabritas Churrumais 185 gr"), "185g");
  assert.equal(extractSize("Topochico 600 OZ"), "600ml");
});

test("plantain chip bags treat 155g and 5.46oz as the same pack", async () => {
  const { sizesCompatible } = await import("../services/sizeExtractorService.js");
  assert.equal(sizesCompatible("155g", "5.46oz"), 2);
  assert.equal(sizesCompatible("5.46oz", "155g"), 2);
});

test("printed 12x16.9oz wins over a catalog 11.3oz can", async () => {
  const pack = parsePackAndSize("JUMEX LATA MANGO 12X16.9oz");
  assert.equal(pack.units_per_case, 12);
  assert.equal(pack.size, "16.9oz");
  const size = await resolveProductSize({
    productName: "JUMEX LATA MANGO 12X16.9oz",
    extractedSize: "16.9oz",
    matchedUpc: "072878122504",
    catalog: { size: "11.3oz", item_name: "Jumex Mango Nectar 11.3oz" },
  });
  assert.equal(size, "16.9oz");
});

test("reads packaging words used on Mexican invoices", () => {
  assert.equal(packagingHint("JUMEX LATA MANGO"), "can");
  assert.deepEqual(searchTokens("JUMEX LATA MANGO"), ["jumex", "mango"]);
  assert.equal(normalizeSizeValue("lata"), null);
});

test("catalog fills Jumex lata size from UPC or description", async () => {
  const byUpc = await lookupCatalogSize("072878122504", "JUMEX LATA MANGO");
  assert.equal(byUpc, "11.3oz");
  const byName = await lookupCatalogSize(null, "JUMEX LATA MANGO");
  assert.equal(byName, "11.3oz");
  const fresa = await lookupCatalogSize(null, "JUMEX LATA FRESA/BANANA");
  assert.equal(fresa, "11.3oz");
});

test("returns null when a product has no size", () => {
  assert.equal(extractSize("Marlboro Red King Box"), null);
  assert.equal(extractSize(""), null);
});

test("treats equivalent beverage volumes as compatible", async () => {
  const { sizesCompatible, sizeToMl } = await import("../services/sizeExtractorService.js");
  assert.ok(Math.abs(sizeToMl("16.9oz") - 500) < 1);
  assert.equal(sizesCompatible("16.9oz", "500ml"), 2);
  assert.equal(sizesCompatible("500ml", "16.9oz"), 2);
  assert.equal(sizesCompatible("16.9 oz", "500 ml"), 2);
  assert.equal(sizesCompatible("16.09oz", "16.9oz"), 2);
  assert.equal(sizesCompatible("12.5oz", "370ml"), 2);
  assert.ok(sizesCompatible("13oz", "370ml") >= 1);
  assert.equal(sizesCompatible("16.9oz", "11.3oz"), -3);
  assert.ok(sizesCompatible("19oz", "16.9oz") > 0);
  assert.ok(sizesCompatible("19oz", "500ml") > 0);
  assert.equal(sizesCompatible("16.9oz", "473ml"), -3);
  assert.equal(sizesCompatible("16.9oz", "475ml"), -3);
  assert.equal(sizesCompatible("16.09oz", "500ml"), 2);
});

test("normalizes typed size corrections", () => {
  assert.equal(normalizeSizeValue("24oz"), "24oz");
  assert.equal(normalizeSizeValue("24 oz"), "24oz");
  assert.equal(normalizeSizeValue("1 L"), "1L");
});

test("display name keeps size when it is already present", () => {
  assert.equal(displayProductName("Coca-Cola 20oz", "20oz"), "Coca-Cola 20oz");
  assert.equal(displayProductName("Coca-Cola", "20oz"), "Coca-Cola 20oz");
  assert.equal(displayProductName("Unknown Brand", null), "Unknown Brand");
});

test("extraction keeps size on the product name and as a field", () => {
  const parsed = parseExtractionJson(`{
    "supplier_name": "ABC WHOLESALE",
    "items": [
      {"product_name": "Coca-Cola 20oz", "size": "20oz", "quantity": 24, "bulk_format": "24x1", "unit_price": 0.85, "total_price": 20.40},
      {"item_name": "Jumex 1L Nectar", "quantity": 12, "extended_price": 13},
      {"item_name": "Water bottle 500ml", "product_size": "500ml", "quantity": 36, "extended_price": 8}
    ]
  }`);
  assert.equal(parsed.items[0].item_name, "Coca-Cola 20oz");
  assert.equal(parsed.items[0].size, "20oz");
  assert.equal(parsed.items[1].item_name, "Jumex 1L Nectar");
  assert.equal(extractSize(parsed.items[1].item_name), "1L");
  assert.equal(parsed.items[2].size, "500ml");
});

test("public item reads a nested matcher upc when invoice_items rows are missing", () => {
  const item = publicItem({
    item_name: "JARRITO MANDARINA 24X13OZ",
    match: { upc: "814285001009", matched_name: "Jarritos Mandarin" },
  });
  assert.equal(item.matched_upc, "814285001009");
});

test("public item includes product_size", () => {
  const item = publicItem({
    id: 1,
    item_name: "Coca-Cola 20oz",
    product_size: "20oz",
    matched_upc: "5000112548995",
    quantity: 24,
    case_quantity: 24,
    units_per_case: 1,
    case_cost: 15,
    per_unit_price: 0.625,
    category: "Beverages",
  });
  assert.equal(item.product_name, "Coca-Cola 20oz");
  assert.equal(item.product_size, "20oz");
  assert.equal(item.matched_upc, "5000112548995");
});

test("public item parses size from the product name when the column is empty", () => {
  const item = publicItem({
    id: 2,
    item_name: "Jumex Mango 1L",
    quantity: 12,
    unit_price: 13,
    extended_price: 13,
  });
  assert.equal(item.product_size, "1L");
});

test("CSV includes a size column", () => {
  const csv = buildInvoiceCsv(
    {
      supplier_name: "ABC WHOLESALE",
      invoice_number: "INV-2024-10234",
      invoice_date: "2024-10-02",
    },
    [
      {
        item_name: "Coca-Cola",
        product_size: "20oz",
        matched_upc: "5000112548995",
        quantity_cases: 24,
        case_quantity: 24,
        case_cost: 15,
        per_unit_price: 0.625,
        extended_price: 15,
      },
      {
        item_name: "Jumex Mango",
        product_size: "1L",
        matched_upc: "072878100268",
        case_quantity: 12,
        case_cost: 13,
        per_unit_price: 1.083,
        extended_price: 13,
      },
    ]
  );
  assert.match(csv, /product_name,size,upc/);
  assert.match(csv, /ABC WHOLESALE,INV-2024-10234,2024-10-02,,,Coca-Cola,20oz,5000112548995/);
  assert.match(csv, /Jumex Mango,1L,072878100268/);
});
