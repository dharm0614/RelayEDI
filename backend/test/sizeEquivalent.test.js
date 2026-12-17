import test from "node:test";
import assert from "node:assert/strict";
import {
  matchSizeEquivalent,
  resetSizeEquivalentCacheForTests,
  sizeEquivalentNote,
  volumeWithinTolerance,
} from "../services/sizeEquivalentService.js";
import { pool, query } from "../lib/db.js";
import { invalidateProductCache, matchInvoiceItems } from "../services/upcMatcher.js";
import { publicItem } from "../services/invoicePresenter.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";

test("500ml is equivalent to 16.9oz within 5%", () => {
  assert.equal(volumeWithinTolerance("500ml", "16.9oz"), true);
  assert.equal(volumeWithinTolerance("1L", "20oz"), false);
  assert.equal(volumeWithinTolerance("1L", "500ml"), false);
});

test("matchSizeEquivalent uses cached 500ml ↔ 16.9oz without a model call", async () => {
  resetSizeEquivalentCacheForTests();
  let asked = 0;
  const ok = await matchSizeEquivalent("500ml", "16.9oz", {
    askModel: async () => {
      asked += 1;
      return false;
    },
  });
  assert.equal(ok, true);
  assert.equal(asked, 0);
  assert.match(sizeEquivalentNote("16.9oz"), /Matched 16\.9oz variant \(size equivalent\)/);
});

test("1L is not equivalent to 20oz even if the model says yes", async () => {
  const ok = await matchSizeEquivalent("1L", "20oz", { askModel: async () => true });
  assert.equal(ok, false);
});

test("in-tolerance uncached pairs ask the model once and cache the answer", async () => {
  resetSizeEquivalentCacheForTests();
  let asked = 0;
  const askModel = async () => {
    asked += 1;
    return true;
  };
  assert.equal(await matchSizeEquivalent("8oz", "236ml", { askModel }), true);
  assert.equal(await matchSizeEquivalent("236ml", "8oz", { askModel }), true);
  assert.equal(asked, 1);
});

test("JUMEX 16.9oz mango tags the 500ml catalog row as size equivalent", async () => {
  invalidateProductCache();
  await query(`DELETE FROM upc_name_aliases WHERE name_normalized = $1`, [
    normalizeName("JUMEX LATA MANGO 12X16.9oz"),
  ]);
  const hit = (await matchInvoiceItems([{ item_name: "JUMEX LATA MANGO 12X16.9oz" }], { liveRemote: false }))[0]
    .match;
  assert.ok(hit.upc);
  assert.notEqual(hit.upc, "072878122504");
  assert.equal(hit.match_method, "size_equivalent");
  assert.match(String(hit.match_note || ""), /Matched 500ml variant \(size equivalent\)/);
});

test("JUMEX 500ML matches a 500ml or 16.9oz catalog mango GTIN", async () => {
  invalidateProductCache();
  await query(`DELETE FROM upc_name_aliases WHERE name_normalized = $1`, [
    normalizeName("JUMEX LATA MANGO 12X500ml"),
  ]);
  const hit = (await matchInvoiceItems([{ item_name: "JUMEX LATA MANGO 12X500ml" }], { liveRemote: false }))[0]
    .match;
  assert.ok(hit.upc);
  assert.notEqual(hit.upc, "072878122504");
  assert.match(`${hit.matched_name || ""} ${hit.brand || ""}`, /mango|jumex/i);
  const row = (await query(`SELECT size, item_name FROM upc_database WHERE upc = $1`, [hit.upc])).rows[0];
  const blob = `${row?.size || ""} ${row?.item_name || ""}`.toLowerCase();
  assert.equal(/11\.?3oz/.test(blob), false);
});

test("COCA COLA 1L does not take a 20oz catalog bottle", async () => {
  invalidateProductCache();
  const hit = (await matchInvoiceItems([{ item_name: "COCA COLA 1L" }], { liveRemote: false }))[0].match;
  if (!hit.upc) return;
  const row = (await query(`SELECT size, item_name, pack_size FROM upc_database WHERE upc = $1`, [hit.upc])).rows[0];
  const blob = `${row?.size || ""} ${row?.item_name || ""} ${row?.pack_size || ""}`.toLowerCase();
  assert.equal(/\b20\s*oz\b/.test(blob), false, `1L Coke must not pin 20oz: ${hit.upc} ${blob}`);
});

test("ALOEVINE 500ML picks a 500ml-class catalog size among variants", async () => {
  invalidateProductCache();
  const hit = (await matchInvoiceItems([{ item_name: "ALOEVINE SABOR PINA 20X500 ML" }], { liveRemote: false }))[0]
    .match;
  assert.ok(hit.upc);
  const row = (await query(`SELECT size, item_name, pack_size FROM upc_database WHERE upc = $1`, [hit.upc])).rows[0];
  const blob = `${row?.size || ""} ${row?.item_name || ""} ${row?.pack_size || ""}`.toLowerCase();
  assert.match(blob, /500\s*ml|16\.9\s*oz/);
});

test("public item surfaces the size-equivalent tag", () => {
  const item = publicItem({
    item_name: "JUMEX 500ML",
    matched_upc: "5507413100037",
    match_method: "size_equivalent",
    match_note: "Matched 16.9oz variant (size equivalent)",
  });
  assert.equal(item.match_note, "Matched 16.9oz variant (size equivalent)");
});

test.after(async () => {
  await pool.end();
});
