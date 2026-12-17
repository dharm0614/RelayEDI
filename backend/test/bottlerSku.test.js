import test from "node:test";
import assert from "node:assert/strict";
import { expandInvoiceLine } from "../lib/invoiceLineNormalize.js";
import { extractSize, parsePackAndSize, searchTokens, sizesCompatible } from "../services/sizeExtractorService.js";
import { expandInvoiceName, invalidateProductCache, matchInvoiceItems, searchNameFor } from "../services/upcMatcher.js";
import { query, pool } from "../lib/db.js";

const GLAC_LINE = "200ZPLBTN1X12 GLAC VWTR";

test("expands compacted Coke bottler SKUs into size, pack, and brand words", () => {
  const expanded = expandInvoiceLine(GLAC_LINE);
  assert.match(expanded, /20(?:\.0)?oz/i);
  assert.match(expanded, /plastic bottle/i);
  assert.match(expanded, /1x12/i);
  assert.match(expanded, /glaceau/i);
  assert.match(expanded, /vitaminwater/i);
  assert.equal(extractSize(GLAC_LINE), "20oz");
  assert.equal(parsePackAndSize(GLAC_LINE).units_per_case, 12);
  assert.equal(searchNameFor(GLAC_LINE), "glaceau vitaminwater");
  assert.ok(searchTokens(GLAC_LINE).includes("glaceau"));
  assert.ok(searchTokens(GLAC_LINE).includes("vitaminwater"));
  assert.equal(expandInvoiceName("20Z CN 24 COKE").toLowerCase().includes("coca-cola"), true);
  assert.equal(extractSize("20ZPLBTN1X24 DSANI"), "20oz");
  assert.match(expandInvoiceLine("20ZPLBTN1X24 DSANI"), /dasani/i);
  assert.equal(extractSize("JUMEX LATA MANGO 12X16.9oz"), "16.9oz");
  assert.equal(parsePackAndSize("JUMEX LATA MANGO 12X16.9oz").units_per_case, 12);
});

test("Coke Glaceau vitaminwater compact SKU matches a real 20oz catalog barcode", async () => {
  invalidateProductCache();
  const hit = (await matchInvoiceItems([{ item_name: GLAC_LINE }], { liveRemote: false }))[0].match;
  assert.ok(hit.upc, "vitaminwater 20oz exists in upc_database and must match");
  const hay = `${hit.brand || ""} ${hit.matched_name || ""}`;
  assert.match(hay, /glaceau|vitamin\s*water/i);
  assert.doesNotMatch(hay, /smartwater/i);
  const row = (await query(`SELECT size, item_name, brand FROM upc_database WHERE upc = $1 LIMIT 1`, [hit.upc])).rows[0];
  assert.ok(row);
  assert.ok(
    sizesCompatible("20oz", row.size) > 0 || /20oz|591ml/i.test(String(row.size || "")),
    `expected a 20oz-class size, got ${row.size}`
  );
});

test.after(async () => {
  await pool.end();
});
