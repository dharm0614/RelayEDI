import test from "node:test";
import assert from "node:assert/strict";
import { pool, query } from "../lib/db.js";
import { seedUniversalMatching } from "../scripts/seedUniversalMatching.js";
import {
  applyAliasRules,
  createAliasRule,
  deleteAliasRule,
  detectSupplier,
  extraNeedlesFromRules,
  listAliasRules,
  listCategories,
  listSizeConversions,
  loadMatchingContext,
} from "../services/matchingRulesService.js";
import { setSizeConversions, sizesCompatible } from "../services/sizeExtractorService.js";

test.before(async () => {
  await seedUniversalMatching();
});

test("product_categories seed includes beverages Mexico/USA and snacks", async () => {
  const cats = await listCategories();
  assert.ok(cats.some((row) => row.category_name === "beverages" && row.region === "Mexico"));
  assert.ok(cats.some((row) => row.category_name === "beverages" && row.region === "USA"));
  assert.ok(cats.some((row) => row.category_name === "snacks" && row.region === "Mexico"));
  const mexicoBev = cats.find((row) => row.category_name === "beverages" && row.region === "Mexico");
  assert.ok(mexicoBev.required_fields.includes("flavor"));
  assert.ok(mexicoBev.required_fields.includes("size"));
});

test("vapes is a first-class matching category in Mexico and USA", async () => {
  const cats = await listCategories();
  const mexico = cats.find((row) => row.category_name === "vapes" && row.region === "Mexico");
  const usa = cats.find((row) => row.category_name === "vapes" && row.region === "USA");
  assert.ok(mexico);
  assert.ok(usa);
  for (const field of ["nicotine_strength_mg", "device_type", "flavor", "pack_size"]) {
    assert.ok(mexico.required_fields.includes(field), field);
    assert.ok(usa.required_fields.includes(field), field);
  }
  const elf = await detectSupplier("Elf Bar USA");
  assert.ok(elf);
  assert.equal(elf.region, "USA");
  assert.ok(elf.categories.includes("vapes"));
  const ctx = await loadMatchingContext({ category: "vapes", region: "USA" });
  const named = applyAliasRules("ELFBAR BC 5000 WM ICE", ctx.rules);
  assert.match(named, /Elf Bar/i);
  assert.match(named, /BC5000/i);
  const needles = extraNeedlesFromRules("LOSTMARY OS5000", ctx.rules);
  assert.ok(needles.some((n) => /lost mary/i.test(n)));
});

test("Jumex detects as Mexico beverages", async () => {
  const hit = await detectSupplier("Jumex Mexico Central");
  assert.ok(hit);
  assert.equal(hit.region, "Mexico");
  assert.ok(hit.categories.includes("beverages"));
});

test("Mexico beverage alias rules map fresa to strawberry and Paketazo to Paketaxo", async () => {
  const ctx = await loadMatchingContext({ category: "beverages", region: "Mexico" });
  const named = applyAliasRules("JUMEX FRESA 500ml", ctx.rules);
  assert.match(named, /strawberry/i);
  const spelled = applyAliasRules("PAKETAZO VERDE GRANDE", ctx.rules);
  assert.match(spelled, /paketaxo/i);
  const needles = extraNeedlesFromRules("ALOEVINE SABOR PINA 1.5L", ctx.rules);
  assert.ok(needles.includes("pineapple") || needles.includes("pina"));
});

test("size conversions treat 500ml as 16.9oz and 28g as 1oz", async () => {
  const rows = await listSizeConversions({ region: "USA" });
  setSizeConversions(rows);
  assert.equal(sizesCompatible("500ml", "16.9oz") > 0, true);
  assert.equal(sizesCompatible("1.5L", "50.7oz") > 0, true);
  assert.equal(sizesCompatible("28g", "1oz") > 0, true);
  assert.equal(sizesCompatible("1 cup", "236.588ml") > 0, true);
  assert.equal(sizesCompatible("1L", "20oz") > 0, false);
  assert.equal(sizesCompatible("16.9oz", "11.3oz") < 0, true);
  assert.equal(sizesCompatible("16oz", "12.5oz") < 0, true);
  assert.equal(sizesCompatible("16oz", "16.9oz") < 0, true);
  assert.equal(sizesCompatible("5000 puffs", "13ml") > 0, true);
  assert.equal(sizesCompatible("13ml", "5000 puffs") > 0, true);
});

test("custom alias rules are org-scoped and searchable both ways", async () => {
  const org = (await query("SELECT id FROM organizations ORDER BY id LIMIT 1")).rows[0];
  if (!org) return;
  const created = await createAliasRule(
    {
      category: "snacks",
      region: "USA",
      alias_type: "flavor",
      source_value: "flamin",
      target_value: "flamin hot",
      priority: 8,
    },
    org.id
  );
  assert.ok(created.id);
  const listed = await listAliasRules({ category: "snacks", region: "USA", organizationId: org.id });
  assert.ok(listed.some((row) => row.source_value.toLowerCase() === "flamin"));
  const needles = extraNeedlesFromRules("CHEESE FLAMIN", listed);
  assert.ok(needles.includes("flamin hot") || needles.includes("flamin"));
  await deleteAliasRule(created.id, org.id);
});

test.after(async () => {
  await pool.end();
});
