import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { isValidGtin } from "../lib/gtin.js";
import { previewDistributorCatalog } from "../services/distributorCatalogService.js";
import { normalizeItemNumber } from "../services/distributorItemAliasService.js";
import { can } from "../middleware/permissions.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const hasDb = Boolean(process.env.DATABASE_URL);

test("item-number helper ignores barcodes and keeps distributor SKUs", () => {
  assert.equal(normalizeItemNumber("277673"), "277673");
  assert.equal(normalizeItemNumber("  316604  "), "316604");
  assert.equal(normalizeItemNumber("072878122504"), "");
});

test("distributor CSV maps item number plus a valid GTIN", () => {
  const preview = previewDistributorCatalog(
    "item_number,description,pack_size,upc\n277673,JUMEX LATA MANGO,16.9oz,072878122504\n"
  );
  assert.equal(preview.rejected.length, 0, JSON.stringify(preview.rejected));
  assert.equal(preview.rows[0].item_number, "277673");
  assert.equal(preview.rows[0].upc, "072878122504");
  assert.equal(isValidGtin(preview.rows[0].upc), true);
});

test("invalid GTIN checksum is rejected at preview, not imported", () => {
  const preview = previewDistributorCatalog(
    "item_number,description,pack_size,upc\n1,BAD GTIN,12oz,072878122505\n"
  );
  assert.equal(preview.rows.length, 0);
  assert.equal(preview.rejected.length, 1);
  assert.equal(preview.rejected[0].errors[0].type, "invalid_barcode");
});

test("rep role can scan catalog but cannot invite, bill, or read invoices", () => {
  assert.equal(can("rep", "catalog.scan"), true);
  assert.equal(can("rep", "invoices.write"), false);
  assert.equal(can("rep", "invoices.read"), false);
  assert.equal(can("rep", "members.invite"), false);
  assert.equal(can("rep", "billing.read"), false);
  assert.equal(can("rep", "billing.write"), false);
});

test("item-number alias matches before name+size and conflicts do not overwrite", { skip: !hasDb }, async () => {
  const { query } = await import("../lib/db.js");
  const { ensureDistributor, importDistributorCatalog } = await import("../services/distributorCatalogService.js");
  const { matchInvoiceItems, invalidateProductCache } = await import("../services/upcMatcher.js");
  await query(fs.readFileSync(path.join(__dirname, "../db/migrations/021_distributor_catalog.sql"), "utf8"));
  await query(fs.readFileSync(path.join(__dirname, "../db/migrations/026_distributor_item_aliases.sql"), "utf8"));

  const dist = await ensureDistributor({ name: `Item Alias Test Co ${Date.now()}`, region: "USA" });
  const csvA = "item_number,description,pack_size,upc\n277673,JUMEX LATA MANGO,16.9oz,072878122504\n";
  const first = await importDistributorCatalog({
    distributorId: dist.id,
    csvText: csvA,
    filename: `item-alias-a-${dist.id}.csv`,
    rematch: false,
  });
  assert.equal(first.imported, 1, JSON.stringify({ rejected: first.rejected_rows, conflicts: first.conflict_rows, msg: first.message }));

  invalidateProductCache();
  const matched = await matchInvoiceItems(
    [{ item_name: "JUMEX MANGO UNKNOWN SIZE", sku: "277673", quantity: 1 }],
    { liveRemote: false, distributorIds: [dist.id] }
  );
  assert.equal(matched[0].match.upc, "072878122504");
  assert.equal(matched[0].match.match_method, "item_number");

  const conflict = await importDistributorCatalog({
    distributorId: dist.id,
    csvText: "item_number,description,pack_size,upc\n277673,JUMEX LATA MANGO,16.9oz,7501013100990\n",
    filename: "item-alias-conflict.csv",
    rematch: false,
  });
  assert.equal(conflict.imported, 0);
  assert.ok(conflict.conflicts >= 1);
  const alias = (
    await query(`SELECT gtin FROM distributor_item_aliases WHERE distributor_id = $1 AND item_number = '277673'`, [
      dist.id,
    ])
  ).rows[0];
  assert.equal(alias.gtin, "072878122504");

  await query(`DELETE FROM distributor_item_aliases WHERE distributor_id = $1`, [dist.id]);
  await query(`DELETE FROM distributor_catalog_conflicts WHERE distributor_id = $1`, [dist.id]);
  await query(`DELETE FROM distributor_catalog_items WHERE distributor_id = $1`, [dist.id]);
  await query(`DELETE FROM catalog_imports WHERE filename LIKE 'item-alias%'`);
  await query(`DELETE FROM regional_suppliers WHERE id = $1`, [dist.id]);
});
