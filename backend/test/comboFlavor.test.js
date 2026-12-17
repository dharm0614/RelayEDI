import test from "node:test";
import assert from "node:assert/strict";
import { pool, query } from "../lib/db.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { gtinCheckDigit } from "../lib/gtin.js";
import { invalidateProductCache, matchInvoiceItems, searchNameFor } from "../services/upcMatcher.js";

const FRESA = "JUMEX LATA FRESA/BANANA 12X16.9oz";
const COCO = "JUMEX LATA COCO Y PINA 12x16.9oz";
const MANGO = "JUMEX LATA MANGO 12X16.9oz";
const FIXTURE_BODY = "000000125009";
const FIXTURE_UPC = `${FIXTURE_BODY}${gtinCheckDigit(FIXTURE_BODY)}`;

async function clearAliases(names) {
  await query(`DELETE FROM upc_name_aliases WHERE name_normalized = ANY($1::text[])`, [
    names.map((name) => normalizeName(name)),
  ]);
}

test("slash and Y combo flavors keep both fruits in the Fuse query", () => {
  assert.equal(searchNameFor(FRESA), "jumex strawberry banana");
  assert.equal(searchNameFor(COCO), "jumex coco pineapple");
  assert.equal(searchNameFor("PAKETAZO VERDE GRANDE"), "paketaxo botanero");
  assert.equal(searchNameFor("AMP 365 ENERGY DRINK PLASTICA 12/500ml (LIMON)"), "amp 365 limon");
});

test("Jumex 16.9oz mango still matches 500ml mango, not the 11.3oz can", async () => {
  invalidateProductCache();
  await clearAliases([MANGO]);
  const hit = (await matchInvoiceItems([{ item_name: MANGO }], { liveRemote: false }))[0].match;
  assert.ok(hit.upc);
  assert.notEqual(hit.upc, "072878122504");
  const row = (await query(`SELECT size, item_name FROM upc_database WHERE upc = $1`, [hit.upc])).rows[0];
  const blob = `${row?.size || ""} ${row?.item_name || ""}`.toLowerCase();
  assert.equal(/11\.?3oz/.test(blob), false);
  assert.match(blob, /500\s*ml|16\.9\s*oz/);
  assert.match(`${hit.matched_name || ""}`, /mango/i);
});

test("Jumex coco y pina 16.9oz matches the 500ml coconut-pineapple GTIN", async () => {
  invalidateProductCache();
  await clearAliases([COCO]);
  const hit = (await matchInvoiceItems([{ item_name: COCO }], { liveRemote: false }))[0].match;
  assert.equal(hit.upc, "7501013100990");
  assert.notEqual(hit.upc, "076406022601");
  const row = (await query(`SELECT size, item_name FROM upc_database WHERE upc = $1`, [hit.upc])).rows[0];
  const blob = `${row?.size || ""} ${row?.item_name || ""}`.toLowerCase();
  assert.match(blob, /500\s*ml|coconut|pineapple|кокос|ананас/);
});

test("Jumex fresa/banana 16.9oz does not pin the 11.3oz can", async () => {
  invalidateProductCache();
  await clearAliases([FRESA]);
  const hit = (await matchInvoiceItems([{ item_name: FRESA }], { liveRemote: false }))[0].match;
  assert.equal(hit.upc, null);
});

test("Jumex fresa/banana 16.9oz matches a same-size strawberry-banana catalog row", async () => {
  invalidateProductCache();
  await clearAliases([FRESA]);
  await query(
    `INSERT INTO upc_database (upc, item_name, brand, size, pack_size, category, source, weight, name_normalized)
     VALUES ($1,$2,'Jumex','500ml','500ml','Beverages','open_food_facts', 20, $3)
     ON CONFLICT (upc) DO UPDATE SET
       item_name = EXCLUDED.item_name,
       size = EXCLUDED.size,
       pack_size = EXCLUDED.pack_size,
       name_normalized = EXCLUDED.name_normalized`,
    [FIXTURE_UPC, "Jumex Strawberry-Banana Nectar 500ml", normalizeName("Jumex Strawberry-Banana Nectar 500ml")]
  );
  try {
    invalidateProductCache();
    const hit = (await matchInvoiceItems([{ item_name: FRESA }], { liveRemote: false }))[0].match;
    assert.equal(hit.upc, FIXTURE_UPC);
    assert.notEqual(hit.upc, "076406023103");
    assert.notEqual(hit.upc, "0076406023103");
  } finally {
    await query(`DELETE FROM upc_name_aliases WHERE upc = $1`, [FIXTURE_UPC]);
    await query(`DELETE FROM upc_database WHERE upc = $1`, [FIXTURE_UPC]);
    invalidateProductCache();
  }
});

test("glued catalog titles like Fresabanano still count as both fruits at the printed size", async () => {
  invalidateProductCache();
  await clearAliases([FRESA]);
  const gluedUpc = `000000125016${gtinCheckDigit("000000125016")}`;
  await query(
    `INSERT INTO upc_database (upc, item_name, brand, size, pack_size, category, source, weight, name_normalized)
     VALUES ($1,$2,'Jumex','500ml','500ml','Beverages','open_food_facts', 20, $3)
     ON CONFLICT (upc) DO UPDATE SET
       item_name = EXCLUDED.item_name,
       size = EXCLUDED.size,
       pack_size = EXCLUDED.pack_size,
       name_normalized = EXCLUDED.name_normalized`,
    [gluedUpc, "Jumex Fresabanano Nectar 500ml", normalizeName("Jumex Fresabanano Nectar 500ml")]
  );
  try {
    invalidateProductCache();
    const hit = (await matchInvoiceItems([{ item_name: FRESA }], { liveRemote: false }))[0].match;
    assert.equal(hit.upc, gluedUpc);
  } finally {
    await query(`DELETE FROM upc_name_aliases WHERE upc = $1`, [gluedUpc]);
    await query(`DELETE FROM upc_database WHERE upc = $1`, [gluedUpc]);
    invalidateProductCache();
  }
});

test("Aloevine 1.5L mango and pina use the same-company 50.7oz GTINs even when brand is mislabeled", async () => {
  invalidateProductCache();
  await clearAliases(["ALOEVINE SABOR MANGO 12X1.5LT", "ALOEVINE SABOR PINA 12X1.5LT"]);
  const mango = (await matchInvoiceItems([{ item_name: "ALOEVINE SABOR MANGO 12X1.5LT" }], { liveRemote: false }))[0]
    .match;
  const pina = (await matchInvoiceItems([{ item_name: "ALOEVINE SABOR PINA 12X1.5LT" }], { liveRemote: false }))[0]
    .match;
  assert.ok(mango.upc);
  assert.ok(pina.upc);
  assert.notEqual(mango.upc, pina.upc);
  assert.notEqual(mango.upc, "884394000057");
  assert.notEqual(pina.upc, "884394000132");
});

test("Paketazo Verde Grande matches Paketaxo Botanero, not a generic or Flamin Hot bag", async () => {
  invalidateProductCache();
  await clearAliases(["PAKETAZO VERDE GRANDE"]);
  await query(
    `INSERT INTO upc_name_aliases (name_normalized, upc, source, hits)
     VALUES ($1, $2, 'go_upc', 9)
     ON CONFLICT DO NOTHING`,
    [normalizeName("PAKETAZO VERDE GRANDE"), "721282202394"]
  );
  const hit = (await matchInvoiceItems([{ item_name: "PAKETAZO VERDE GRANDE" }], { liveRemote: false }))[0].match;
  assert.ok(hit.upc, "Paketaxo Botanero exists in upc_database");
  assert.notEqual(hit.upc, "721282202394");
  assert.notEqual(hit.upc, "7500478045327");
  const row = (await query(`SELECT item_name, brand, pack_size FROM upc_database WHERE upc = $1`, [hit.upc])).rows[0];
  assert.match(`${row?.item_name || ""} ${row?.brand || ""}`, /botanero/i);
});

test("Aloevine pineapple 500ml matches even when Go-UPC description lists other fruits", async () => {
  invalidateProductCache();
  const line = "ZZTESTVINE SABOR PINA 20X500 ML";
  await clearAliases([line]);
  const upc = `000000125030${gtinCheckDigit("000000125030")}`;
  await query(
    `INSERT INTO upc_database (upc, item_name, brand, size, pack_size, description, category, source, weight, name_normalized)
     VALUES ($1,'ZZTESTVINE Aloe Vera Drink Pineapple 16.9oz','ZZTESTVINE','16.9oz','16.9oz',
       'Flavors: Strawberry, Kiwi, Coconut, Mango, Pineapple','Beverages','go_upc', 24, $2)
     ON CONFLICT (upc) DO UPDATE SET item_name = EXCLUDED.item_name, size = EXCLUDED.size, description = EXCLUDED.description`,
    [upc, normalizeName("ZZTESTVINE Aloe Vera Drink Pineapple 16.9oz")]
  );
  try {
    const hit = (await matchInvoiceItems([{ item_name: line }], { liveRemote: false }))[0].match;
    assert.equal(hit.upc, upc);
  } finally {
    await query(`DELETE FROM upc_name_aliases WHERE upc = $1`, [upc]);
    await query(`DELETE FROM upc_database WHERE upc = $1`, [upc]);
    invalidateProductCache();
  }
});

test("invoice section headers stay unmatched", async () => {
  invalidateProductCache();
  const hit = (await matchInvoiceItems([{ item_name: "ABARROTES" }], { liveRemote: false }))[0].match;
  assert.equal(hit.upc, null);
});

test("Penafiel naranja 600ml matches a naranjada catalog row", async () => {
  invalidateProductCache();
  const upc = `000000125023${gtinCheckDigit("000000125023")}`;
  await query(
    `INSERT INTO upc_database (upc, item_name, brand, size, pack_size, category, source, weight, name_normalized)
     VALUES ($1,'Peñafiel Naranjada 600ml','Peñafiel','600ml','600ml','Beverages','open_food_facts', 20, $2)
     ON CONFLICT (upc) DO UPDATE SET item_name = EXCLUDED.item_name, size = EXCLUDED.size, pack_size = EXCLUDED.pack_size`,
    [upc, normalizeName("Peñafiel Naranjada 600ml")]
  );
  try {
    const hit = (await matchInvoiceItems([{ item_name: "PENAFIEL NARANJA 24x600 ml" }], { liveRemote: false }))[0].match;
    assert.ok(hit.upc, "Peñafiel naranjada 600ml exists in the catalog");
    assert.match(`${hit.matched_name || ""} ${hit.brand || ""}`, /naranja/i);
  } finally {
    await query(`DELETE FROM upc_name_aliases WHERE upc = $1`, [upc]);
    await query(`DELETE FROM upc_database WHERE upc = $1`, [upc]);
    invalidateProductCache();
  }
});

test("Amp 365 500ml lemon stays unmatched when catalog has no 500ml Amp 365 lemon", async () => {
  invalidateProductCache();
  await clearAliases(["AMP 365 ENERGY DRINK PLASTICA 12/500ml (LIMON)"]);
  const hit = (
    await matchInvoiceItems([{ item_name: "AMP 365 ENERGY DRINK PLASTICA 12/500ml (LIMON)" }], { liveRemote: false })
  )[0].match;
  assert.equal(hit.upc, null);
  assert.notEqual(hit.upc, "5712874267063");
  assert.notEqual(hit.upc, "7401005913594");
  assert.notEqual(hit.upc, "012000126345");
});

test.after(async () => {
  await pool.end();
});
