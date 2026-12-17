import test from "node:test";
import assert from "node:assert/strict";
import { isVapeProduct, parseNicotineMgPerMl, parsePuffCount, parseVapeMetadata, inferDeviceType, nicotinePercentToMgml, nicotineMgmlToPercent } from "../lib/vapeMeta.js";
import { extractSize, sizesCompatible } from "../services/sizeExtractorService.js";
import { canonicalFlavor } from "../lib/flavorCanonical.js";

test("tight classifier keeps Elf Bar and drops Almond Breeze / steam dumplings", () => {
  assert.equal(isVapeProduct({ item_name: "Elfbar BC5000 Watermelon Ice", brand: "Elf Bar" }), true);
  assert.equal(isVapeProduct({ item_name: "JUUL Virginia Tobacco pods", brand: "JUUL" }), true);
  assert.equal(isVapeProduct({ item_name: "Almond Breeze Almondmilk Original", brand: "Blue Diamond" }), false);
  assert.equal(isVapeProduct({ item_name: "8 raviolis a la vapeur", brand: "Picard" }), false);
  assert.equal(isVapeProduct({ item_name: "Protein Puff Bar Chocolate Chip", brand: "Promix" }), false);
  assert.equal(isVapeProduct({ item_name: "Enjoy Special-Flakes", brand: "Wurzener" }), false);
  assert.equal(isVapeProduct({ item_name: "Carrefour Extra Saumon Fumé", brand: "Carrefour" }), false);
  assert.equal(nicotinePercentToMgml(0.3), 3);
  assert.equal(nicotineMgmlToPercent(50), 5);
});

test("parses nicotine mg/ml, puff counts, and device type", () => {
  assert.equal(parseNicotineMgPerMl("Elf Bar BC5000 5% 5000 puffs"), 50);
  assert.equal(parseNicotineMgPerMl("10ml 6mg/g Cola"), 6);
  assert.equal(parsePuffCount("BC5000 5000 puffs disposable"), 5000);
  assert.equal(inferDeviceType({ item_name: "Elf Bar BC5000" }), "disposable");
  assert.equal(inferDeviceType({ item_name: "JUUL pods 4pk" }), "pod");
  assert.equal(inferDeviceType({ item_name: "88 Vape e-liquid 10ml" }), "e_liquid");
  const meta = parseVapeMetadata({ item_name: "Lost Mary OS5000 Blue Razz 5% 5000 puffs", brand: "Lost Mary" });
  assert.equal(meta.device_type, "disposable");
  assert.equal(meta.nicotine_strength_mg, 50);
  assert.equal(meta.size, "5000 puffs");
});

test("5000 puffs extracts and equals 13ml", () => {
  assert.equal(extractSize("Elf Bar BC5000 5000 puffs"), "5000puffs");
  assert.equal(sizesCompatible("5000 puffs", "13ml") > 0, true);
  assert.equal(canonicalFlavor("menthol"), "menthol");
  assert.equal(canonicalFlavor("virginia tobacco"), "tobacco");
});
