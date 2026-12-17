import test from "node:test";
import assert from "node:assert/strict";
import { pool, query } from "../lib/db.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { invalidateProductCache, matchInvoiceItems } from "../services/upcMatcher.js";

const KNOWN = [
  { item_name: "PEPSI COLA 24X12 OZ", expect: /pepsi/i },
  { item_name: "COCA COLA MINI 24/237ML", expect: /coca/i },
  { item_name: "SPRITE MEXICANO 24X500 OZ MEDIO LITRO", expect: /sprite/i },
  { item_name: "JUMEX LATA MANGO 12X16.9oz", expect: /mango/i },
  { item_name: "JUMEX LATA COCO Y PINA 12x16.9oz", expect: /coco|pineapple|ананас/i },
  { item_name: "JARRITO MANDARINA 24X13oz", expect: /jarrito/i },
  { item_name: "JARRITO TAMARINDO 24x13oz", expect: /tamarind/i },
  { item_name: "JARRITO AGUA MINERAL 24x12.5oz", expect: /mineragua|mineral/i },
  { item_name: "ELECTROLIT BEBIDA CHERRY ICE 12/625 ML", expect: /cherry/i },
  { item_name: "ELECTROLIT BEBIDA MORA AZUL 12/625ml", expect: /blue|mora/i },
  { item_name: "SQUIRT MEXICANO 24X12 OZ", expect: /squirt/i },
  { item_name: "TOPOCHICO 24X12 OZ vidrio", expect: /topo/i },
  { item_name: "VOLT BLUE ENERGY BLUEBERRY 15X16 OZ", expect: /volt/i },
];

test("Pepsi 12oz matches a 12oz Pepsi, not the 20oz bottle", async () => {
  invalidateProductCache();
  await query(`DELETE FROM upc_name_aliases WHERE name_normalized = $1`, [
    normalizeName("PEPSI COLA 24X12 OZ"),
  ]);
  const hit = (await matchInvoiceItems([{ item_name: "PEPSI COLA 24X12 OZ" }], { liveRemote: false }))[0].match;
  assert.ok(hit.upc, "Pepsi 12oz exists in upc_database and must match");
  assert.match(String(hit.matched_name || hit.brand), /pepsi/i);
  assert.notEqual(hit.upc, "012000161155");
});

test("Jumex 16.9oz lata matches 500ml mango, not the 11.3oz can", async () => {
  invalidateProductCache();
  await query(`DELETE FROM upc_name_aliases WHERE name_normalized = $1`, [
    normalizeName("JUMEX LATA MANGO 12X16.9oz"),
  ]);
  const hit = (await matchInvoiceItems([{ item_name: "JUMEX LATA MANGO 12X16.9oz" }], { liveRemote: false }))[0].match;
  assert.ok(hit.upc, "16.9oz Jumex mango is the same pack as 500ml in upc_database");
  assert.notEqual(hit.upc, "072878122504");
  const row = (
    await query(`SELECT size, item_name, pack_size FROM upc_database WHERE upc = $1 LIMIT 1`, [hit.upc])
  ).rows[0];
  const blob = `${row?.size || ""} ${row?.item_name || ""} ${row?.pack_size || ""}`.toLowerCase();
  assert.equal(/11\.?3oz/.test(blob), false, `wrong catalog size for ${hit.upc} ${blob}`);
  assert.match(blob, /500\s*ml|16\.9\s*oz/);
  assert.match(`${hit.matched_name || ""} ${hit.brand || ""}`, /mango/i);
});

test("known Mexico Central / national packs in the catalog all match", async () => {
  invalidateProductCache();
  await query(`DELETE FROM upc_name_aliases WHERE name_normalized = ANY($1::text[])`, [
    KNOWN.map((line) => normalizeName(line.item_name)),
  ]);
  const missed = [];
  for (const line of KNOWN) {
    const hit = (await matchInvoiceItems([{ item_name: line.item_name }], { liveRemote: false }))[0].match;
    const ok = Boolean(hit.upc && line.expect.test(`${hit.matched_name || ""} ${hit.brand || ""}`));
    if (!ok) missed.push({ name: line.item_name, upc: hit.upc, matched: hit.matched_name, method: hit.match_method });
  }
  assert.equal(missed.length, 0, `known catalog products missed: ${JSON.stringify(missed)}`);
});

test("Electrolit mora azul prefers a 625ml catalog row over an unsized one", async () => {
  invalidateProductCache();
  const hit = (
    await matchInvoiceItems([{ item_name: "ELECTROLIT BEBIDA MORA AZUL 12/625ml" }], { liveRemote: false })
  )[0].match;
  assert.ok(hit.upc);
  const row = (
    await query(`SELECT size, item_name, pack_size FROM upc_database WHERE upc = $1 LIMIT 1`, [hit.upc])
  ).rows[0];
  const blob = `${row?.size || ""} ${row?.item_name || ""} ${row?.pack_size || ""}`.toLowerCase();
  assert.equal(/10\s*oz/.test(blob), false, `must not pick 10oz Electrolit for a 625ml line: ${blob}`);
  assert.equal(Boolean(row?.size && /625|21oz|21 oz/.test(blob)), true, `expected 625ml-class size, got ${blob}`);
});

test("1.5L Aloevine pineapple matches the same-company 50.7oz pina GTIN, not OKF", async () => {
  invalidateProductCache();
  const hit = (await matchInvoiceItems([{ item_name: "ALOEVINE SABOR PINA 12X1.5LT" }], { liveRemote: false }))[0]
    .match;
  assert.ok(hit.upc);
  assert.notEqual(hit.upc, "884394000132");
});

test.after(async () => {
  await pool.end();
});
