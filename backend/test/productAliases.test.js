import test from "node:test";
import assert from "node:assert/strict";
import { aliasesForProduct, canonicalBrandFor, searchNeedlesForInvoice, sizeAliasesFor } from "../lib/productNormalize.js";
import { parseSupplierCsv, mapSupplierRow } from "../services/supplierCatalogService.js";
import { pool, query } from "../lib/db.js";
import { replaceProductAliases, findProductsByAliases } from "../services/productAliasService.js";
import { recordUserContribution } from "../services/userCorrectionService.js";

test("Aloevine 1.5L stored as brand Aloe still emits Aloevine aliases and 1.5L size", () => {
  const aliases = aliasesForProduct({
    upc: "896650001463",
    item_name: "MANGO FLAVORED REFRESHING ALOE VERA DRINK, MANGO",
    brand: "Aloe",
    size: "50.7oz",
    pack_size: "50.7 fl oz/1.5 L",
  });
  assert.equal(canonicalBrandFor({ upc: "896650001463", brand: "Aloe", item_name: "MANGO" }), "aloevine");
  assert.ok(aliases.some((row) => row.alias_type === "brand" && row.alias_value_normalized === "aloevine"));
  assert.ok(aliases.some((row) => row.alias_type === "brand" && row.alias_value_normalized === "aloe"));
  assert.ok(sizeAliasesFor({ size: "50.7oz" }).includes("1.5l"));
  assert.ok(searchNeedlesForInvoice("ALOEVINE SABOR MANGO 12X1.5LT").includes("aloevine"));
});

test("Paketazo invoice needles include Paketaxo Botanero", () => {
  const needles = searchNeedlesForInvoice("PAKETAZO VERDE GRANDE");
  assert.ok(needles.includes("paketaxo"));
  assert.ok(needles.includes("botanero"));
});

test("supplier CSV maps GTIN column onto upc", () => {
  const rows = parseSupplierCsv("gtin,product_name,brand,size,flavor\n896650001463,Mango Aloe,Aloevine,1.5L,mango\n");
  const mapped = mapSupplierRow(rows[0], "supplier_aloevine");
  assert.equal(mapped.upc, "896650001463");
  assert.match(mapped.item_name, /mango/i);
  assert.equal(mapped.size, "1.5L");
  assert.equal(mapped.source, "supplier_aloevine");
});

test("Aloevine alias search finds 896650001463 from brand Aloe", async () => {
  const product = (
    await query(`SELECT upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized FROM upc_database WHERE upc = $1`, [
      "896650001463",
    ])
  ).rows[0];
  assert.ok(product, "Aloevine mango 1.5L GTIN must exist in upc_database");
  await replaceProductAliases(product);
  const hits = await findProductsByAliases("ALOEVINE SABOR MANGO 12X1.5LT");
  assert.ok(hits.some((row) => row.upc === "896650001463"));
});

test("user contributions count distinct stores before shared catalog promotion", async () => {
  const store = (await query(`SELECT id FROM stores ORDER BY id LIMIT 1`)).rows[0];
  if (!store) return;
  await query(`DELETE FROM user_contributions WHERE upc = $1`, ["000000000001"]);
  const first = await recordUserContribution({
    upc: "000000000001",
    productName: "Amp 365 lemon 500ml",
    storeId: store.id,
  });
  const second = await recordUserContribution({
    upc: "000000000001",
    productName: "Amp 365 lemon 500ml",
    storeId: store.id,
  });
  assert.equal(first.stores, 1);
  assert.equal(second.stores, 1);
  await query(`DELETE FROM user_contributions WHERE upc = $1`, ["000000000001"]);
});

test.after(async () => {
  await pool.end();
});
