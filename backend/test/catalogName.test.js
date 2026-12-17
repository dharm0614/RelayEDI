import test from "node:test";
import assert from "node:assert/strict";
import { pickOffProductName, preferCatalogName, latinLetterRatio } from "../lib/catalogName.js";
import { companyPrefix } from "../lib/gtin.js";

test("prefers a Latin-script catalog name over a longer Cyrillic dump title", () => {
  const russian = "Jumex Сок юмикс кокосово-ананасовый 500ml пл/бут";
  const english = "Coconut Pineapple Nectar";
  assert.equal(preferCatalogName(russian, english), english);
  assert.ok(latinLetterRatio(english) > latinLetterRatio(russian));
});

test("pickOffProductName uses English or Spanish when the default title is not Latin", () => {
  const name = pickOffProductName({
    product_name: "Сок юмикс кокосово-ананасовый",
    product_name_en: "Coconut Pineapple Nectar",
    product_name_es: "Néctar coco piña",
  });
  assert.equal(name, "Coconut Pineapple Nectar");
});

test("companyPrefix groups 12-digit and 13-digit GTINs from the same manufacturer", () => {
  assert.equal(companyPrefix("896650001463"), "8966500");
  assert.equal(companyPrefix("0896650001524"), "8966500");
  assert.equal(companyPrefix("7501013100990"), "7501013");
  assert.equal(companyPrefix("12"), "");
});
