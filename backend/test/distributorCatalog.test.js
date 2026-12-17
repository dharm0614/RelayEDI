import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { isValidGtin } from "../lib/gtin.js";
import { SOURCE_CONFIDENCE, SOURCE_RANK } from "../services/upcMatcher.js";
import { previewDistributorCatalog } from "../services/distributorCatalogService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const hasDb = Boolean(process.env.DATABASE_URL);

function loadCsv(name) {
  return fs.readFileSync(path.join(__dirname, "../fixtures", name), "utf8");
}

test("distributor catalog confidence ranks above user scans and Go-UPC", () => {
  assert.ok(SOURCE_CONFIDENCE.distributor_catalog > SOURCE_CONFIDENCE.user_scan);
  assert.ok(SOURCE_CONFIDENCE.user_scan > SOURCE_CONFIDENCE.go_upc);
  assert.equal(SOURCE_CONFIDENCE.distributor_catalog, 9);
  assert.equal(SOURCE_CONFIDENCE.user_scan, 7);
  assert.equal(SOURCE_CONFIDENCE.go_upc, 5);
  assert.ok(SOURCE_RANK.distributor_catalog < SOURCE_RANK.go_upc);
  assert.ok(SOURCE_RANK.distributor_catalog < SOURCE_RANK.user_scan);
});

test("PrimeMart sample CSV maps Mexican GTINs with valid check digits", () => {
  const preview = previewDistributorCatalog(loadCsv("distributor-primemart-sample.csv"));
  assert.equal(preview.rejected.length, 0, JSON.stringify(preview.rejected));
  assert.ok(preview.rows.length >= 8, `got ${preview.rows.length}`);
  const jumex = preview.rows.find((row) => row.upc === "072878122504");
  assert.ok(jumex, "Jumex mango GTIN missing");
  assert.match(jumex.item_name, /JUMEX/i);
  assert.equal(jumex.source, "distributor_catalog");
  assert.equal(jumex.weight, SOURCE_CONFIDENCE.distributor_catalog * 10);
  for (const row of preview.rows) {
    assert.equal(isValidGtin(row.upc), true, row.upc);
  }
});

test("VapeRoyalty sample CSV maps ZYN, VELO, and Grizzly pouch GTINs", () => {
  const preview = previewDistributorCatalog(loadCsv("distributor-vaperoyalty-sample.csv"));
  assert.equal(preview.rejected.length, 0, JSON.stringify(preview.rejected));
  assert.ok(preview.rows.length >= 15, `got ${preview.rows.length}`);
  const zyn = preview.rows.find((row) => row.upc === "609249900043");
  assert.ok(zyn);
  assert.match(zyn.item_name, /ZYN COOL MINT/i);
  const velo = preview.rows.find((row) => row.upc === "840170618083");
  assert.ok(velo);
  assert.match(velo.item_name, /VELO/i);
  const grizzly = preview.rows.find((row) => row.upc === "042100008715");
  assert.ok(grizzly);
  assert.match(grizzly.item_name, /GRIZZLY/i);
  for (const row of preview.rows) {
    assert.equal(isValidGtin(row.upc), true, row.upc);
  }
});

test("same GTIN from two distributors stays a regional variant at parse time", () => {
  const mx = previewDistributorCatalog(loadCsv("distributor-primemart-sample.csv"));
  const extra = previewDistributorCatalog(
    "gtin,product_name,pack_size,category,cost,brand\n072878122504,JUMEX LATA MANGO,16.9oz,Beverages,25.10,Jumex\n"
  );
  assert.equal(extra.rows.length, 1);
  assert.equal(extra.rows[0].upc, mx.rows.find((row) => row.upc === "072878122504").upc);
  assert.notEqual(extra.rows[0].cost, mx.rows.find((row) => row.upc === "072878122504").cost);
});

test("PrimeMart and vape distributor CSVs seed upc_database and keep regional variants", { skip: !hasDb }, async () => {
  const { query } = await import("../lib/db.js");
  const { ensureDistributor, importDistributorCatalog } = await import("../services/distributorCatalogService.js");
  const { matchInvoiceItems, invalidateProductCache } = await import("../services/upcMatcher.js");

  const sql = fs.readFileSync(path.join(__dirname, "../db/migrations/021_distributor_catalog.sql"), "utf8");
  await query(sql);
  await query(fs.readFileSync(path.join(__dirname, "../db/migrations/026_distributor_item_aliases.sql"), "utf8"));

  const primemart = await ensureDistributor({ name: "PrimeMart Test", region: "Mexico", categories: ["Beverages"] });
  const vape = await ensureDistributor({ name: "VapeRoyalty Test", region: "USA", categories: ["Tobacco", "Vapes"] });

  const mx = await importDistributorCatalog({
    distributorId: primemart.id,
    csvText: loadCsv("distributor-primemart-sample.csv"),
    filename: "primemart-test.csv",
    rematch: false,
  });
  assert.ok(mx.imported >= 8, JSON.stringify(mx));
  assert.equal(mx.source_confidence, 9);

  const vp = await importDistributorCatalog({
    distributorId: vape.id,
    csvText: loadCsv("distributor-vaperoyalty-sample.csv"),
    filename: "vaperoyalty-test.csv",
    rematch: false,
  });
  assert.ok(vp.imported >= 15, JSON.stringify(vp));

  const jumex = (await query(`SELECT upc, source, weight FROM upc_database WHERE upc = '072878122504'`)).rows[0];
  assert.equal(jumex.source, "distributor_catalog");
  assert.ok(jumex.weight >= 90);

  const zyn = (await query(`SELECT upc, source, weight FROM upc_database WHERE upc = '609249900043'`)).rows[0];
  assert.equal(zyn.source, "distributor_catalog");

  const second = await ensureDistributor({ name: "Sysco Latin Test", region: "Mexico", categories: ["Beverages"] });
  const again = await importDistributorCatalog({
    distributorId: second.id,
    csvText: "gtin,product_name,pack_size,category,cost,brand\n072878122504,JUMEX LATA MANGO,16.9oz,Beverages,25.10,Jumex\n",
    filename: "sysco-variant.csv",
    rematch: false,
  });
  assert.equal(again.imported, 1);
  assert.ok(again.regional_variants >= 1);
  const copies = (
    await query(`SELECT COUNT(*)::int AS n FROM distributor_catalog_items WHERE gtin = '072878122504'`)
  ).rows[0].n;
  assert.ok(copies >= 2, "same GTIN from two distributors must both be stored");

  invalidateProductCache();
  const matched = await matchInvoiceItems(
    [{ item_name: "ZYN COOL MINT 3MG 5/15 CT", size: "15ct", quantity: 3, unit_price: 4, upc: "609249900043" }],
    { liveRemote: false, distributorIds: [vape.id] }
  );
  assert.equal(matched[0].match.upc, "609249900043");
  assert.ok(matched[0].match.confidence >= 0.5);

  await query(`DELETE FROM distributor_catalog_items WHERE distributor_id = ANY($1)`, [
    [primemart.id, vape.id, second.id],
  ]);
  await query(`DELETE FROM catalog_imports WHERE filename LIKE '%test.csv' OR filename = 'sysco-variant.csv'`);
  await query(`DELETE FROM regional_suppliers WHERE id = ANY($1)`, [[primemart.id, vape.id, second.id]]);
});

test.after(async () => {
  const { pool } = await import("../lib/db.js");
  await pool.end().catch(() => {});
});
