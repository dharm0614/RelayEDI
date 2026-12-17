import test from "node:test";
import assert from "node:assert/strict";
import { invalidateProductCache, matchInvoiceItems } from "../services/upcMatcher.js";
import { buildModisoftCsv } from "../services/csvExport.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { pool, query } from "../lib/db.js";

test("fuzzy-matches convenience store invoice lines to UPC catalog", async () => {
  invalidateProductCache();
  const names = ["Coca-Cola Classic 20oz", "Pepsi 20oz Bottle", "Doritos Nacho Cheese 9.25oz"];
  await query(`DELETE FROM upc_name_aliases WHERE name_normalized = ANY($1::text[])`, [
    names.map((name) => normalizeName(name)),
  ]);
  const matched = await matchInvoiceItems(
    [
      { item_name: names[0], quantity: 24, unit_price: 1.49, total_price: 35.76 },
      { item_name: names[1], quantity: 24, unit_price: 1.45, total_price: 34.8 },
      { item_name: names[2], quantity: 12, unit_price: 3.29, total_price: 39.48 },
    ],
    { liveRemote: false }
  );

  assert.equal(matched[0].match.upc, "049000006346");
  assert.ok(matched[0].match.confidence >= 0.6);
  assert.equal(matched[1].match.brand, "Pepsi");
  assert.ok(matched[1].match.upc);
  assert.ok(matched[1].match.confidence >= 0.5);
  assert.match(matched[2].match.matched_name, /Doritos/i);
});

test("falls back to substring matching when Fuse finds nothing tight", async () => {
  invalidateProductCache();
  await query(`DELETE FROM upc_name_aliases WHERE name_normalized = $1`, [
    normalizeName("jack links beef jerky original"),
  ]);
  const matched = await matchInvoiceItems(
    [{ item_name: "jack links beef jerky original", quantity: 1, unit_price: 5.49, total_price: 5.49 }],
    { liveRemote: false }
  );
  assert.ok(matched[0].match.upc);
  assert.match(matched[0].match.matched_name, /Jack Link/i);
});

test("writes headerless Modisoft CSV rows", () => {
  const csv = buildModisoftCsv(
    [
      {
        item_name: "Snickers Bar",
        quantity: 36,
        unit_price: 1.19,
        total_price: 42.84,
        supplier: "McLane Company",
        match: {
          upc: "040000422249",
          matched_name: "Snickers Bar",
          brand: "Mars",
          category: "Candy",
        },
      },
    ],
    "McLane Company"
  );
  assert.equal(csv.split("\n").length, 1);
  assert.equal(
    csv,
    "040000422249,Snickers Bar,Mars,36,1.19,42.84,Candy,McLane Company"
  );
});

test.after(async () => {
  await pool.end();
});
