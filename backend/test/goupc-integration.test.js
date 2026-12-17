import test from "node:test";
import assert from "node:assert/strict";
import { pool, query } from "../lib/db.js";
import { isValidGtin, normalizeGtin } from "../lib/gtin.js";
import { invalidateProductCache, matchInvoiceItems } from "../services/upcMatcher.js";
import { lookupCode, queryGoUpcByBarcode } from "../services/goUpcService.js";
import {
  COVERAGE_INVOICE_LINES,
  MEXICAN_INVOICE_LINES,
  NATIONAL_INVOICE_LINES,
  scoreMatches,
} from "../db/invoiceFixtures.js";

test("GTIN check digits accept Coca-Cola 049000006346", () => {
  assert.equal(normalizeGtin("049000006346"), "049000006346");
  assert.equal(isValidGtin("049000006346"), true);
});

test("real catalog has thousands of valid GTINs after load", async () => {
  const total = (await query("SELECT COUNT(*)::int AS n FROM upc_database")).rows[0].n;
  const fake = (await query("SELECT COUNT(*)::int AS n FROM upc_database WHERE source = 'go_upc_catalog'")).rows[0].n;
  const real = (
    await query(
      "SELECT COUNT(*)::int AS n FROM upc_database WHERE source IN ('usda_fdc','go_upc','seed','open_food_facts','curated')"
    )
  ).rows[0].n;
  assert.equal(fake, 0);
  assert.ok(total >= 5000, `expected 5000+ real products, got ${total}`);
  assert.ok(real >= 5000);
  const sample = (await query("SELECT upc FROM upc_database WHERE source = 'usda_fdc' LIMIT 200")).rows;
  const valid = sample.filter((row) => isValidGtin(row.upc)).length;
  assert.ok(valid >= sample.length * 0.95, "USDA rows should have valid check digits");
});

test("known Coca-Cola barcode matches locally without a new paid call", async () => {
  invalidateProductCache();
  const before = (
    await query("SELECT COALESCE(SUM(cost_cents),0)::int AS cost FROM go_upc_calls WHERE code IN ('049000006346','49000006346')")
  ).rows[0].cost;
  const matched = await matchInvoiceItems([{ item_name: "Coke can", upc: "049000006346", barcode: "049000006346" }]);
  const after = (
    await query("SELECT COALESCE(SUM(cost_cents),0)::int AS cost FROM go_upc_calls WHERE code IN ('049000006346','49000006346')")
  ).rows[0].cost;
  assert.ok(matched[0].match.upc);
  assert.match(String(matched[0].match.upc).replace(/\D/g, ""), /49000006346/);
  assert.match(matched[0].match.match_method, /upc_exact|go_upc/);
  assert.equal(after, before);
});

test("unknown barcode hits Go-UPC once then serves from cache", async () => {
  invalidateProductCache();
  const name = `Unknown integration snack ${Date.now().toString(36)}`;
  const upc = "781138811156";
  const first = await queryGoUpcByBarcode(upc, { queryName: name });
  assert.ok(first?.upc);
  const before = (
    await query("SELECT COUNT(*)::int AS n, COALESCE(SUM(cost_cents),0)::int AS cost FROM go_upc_calls WHERE code='781138811156'")
  ).rows[0];
  const second = await lookupCode(upc, { queryName: name });
  const after = (
    await query("SELECT COUNT(*)::int AS n, COALESCE(SUM(cost_cents),0)::int AS cost FROM go_upc_calls WHERE code='781138811156'")
  ).rows[0];
  assert.ok(second?.upc);
  assert.ok(after.n > before.n);
  assert.equal(after.cost, before.cost);
});

test("national invoice lines match at 85%+", async () => {
  invalidateProductCache();
  const rows = [];
  for (const line of NATIONAL_INVOICE_LINES) {
    const matched = await matchInvoiceItems([{ item_name: line.item_name }]);
    const hit = matched[0].match;
    const ok = Boolean(hit.upc && (line.expect.test(hit.matched_name || "") || line.expect.test(hit.brand || "")));
    rows.push({ ...line, ok, method: hit.match_method, name: hit.matched_name });
  }
  const score = scoreMatches(rows);
  assert.ok(score.accuracy >= 0.85, `national accuracy ${score.accuracy} rows=${JSON.stringify(rows)}`);
});

test("Mexican grocery invoice lines match at 85%+", async () => {
  invalidateProductCache();
  const rows = [];
  for (const line of MEXICAN_INVOICE_LINES) {
    const matched = await matchInvoiceItems([{ item_name: line.item_name }]);
    const hit = matched[0].match;
    const ok = Boolean(hit.upc && (line.expect.test(hit.matched_name || "") || line.expect.test(hit.brand || "")));
    rows.push({ ...line, ok, method: hit.match_method, name: hit.matched_name });
  }
  const score = scoreMatches(rows);
  assert.ok(score.accuracy >= 0.85, `ethnic accuracy ${score.accuracy} rows=${JSON.stringify(rows)}`);
});

test("c-store category coverage lines match at 95%+", async () => {
  invalidateProductCache();
  const rows = [];
  for (const line of COVERAGE_INVOICE_LINES) {
    const matched = await matchInvoiceItems([{ item_name: line.item_name }]);
    const hit = matched[0].match;
    const ok = Boolean(hit.upc && (line.expect.test(hit.matched_name || "") || line.expect.test(hit.brand || "")));
    rows.push({ ...line, ok, method: hit.match_method, name: hit.matched_name });
  }
  const score = scoreMatches(rows);
  assert.ok(score.accuracy >= 0.95, `coverage ${score.accuracy} rows=${JSON.stringify(rows)}`);
});

test("does not pin a printed 16.9oz Jumex pack to the 11.3oz catalog can", async () => {
  invalidateProductCache();
  const matched = await matchInvoiceItems([{ item_name: "JUMEX LATA MANGO 12X16.9oz", size: "16.9oz" }]);
  const hit = matched[0].match || {};
  assert.notEqual(hit.upc, "072878122504");
  if (!hit.upc) {
    assert.equal(hit.match_method, "none");
    assert.ok(Array.isArray(hit.candidates));
    assert.ok(hit.candidates.length <= 1);
    const can = hit.candidates.find((row) => row.upc === "072878122504" || /11\.3/.test(String(row.size || "")));
    if (can) {
      assert.ok(can.confidence >= 0.8);
      assert.ok(can.note, "11.3oz catalog can must be labeled as a size mismatch or missing size");
    }
    return;
  }
  assert.doesNotMatch(String(hit.matched_name || ""), /naranja|orange|unico/i);
  const row = (
    await query(
      `SELECT size, item_name, pack_size FROM upc_database
       WHERE regexp_replace(upc, '[^0-9]', '', 'g') = $1
          OR right(regexp_replace(upc, '[^0-9]', '', 'g'), 12) = $2
       LIMIT 1`,
      [String(hit.upc).replace(/\D/g, ""), String(hit.upc).replace(/\D/g, "").slice(-12)]
    )
  ).rows[0];
  const catalog = `${row?.size || ""} ${row?.item_name || ""} ${row?.pack_size || ""}`.toLowerCase();
  assert.equal(/11\.?3oz/.test(catalog), false, `wrong catalog size for ${hit.upc} ${catalog}`);
});

test("matches Mexican invoice lines that already exist at a compatible size", async () => {
  invalidateProductCache();
  const tamarindo = (await matchInvoiceItems([{ item_name: "JARRITO TAMARINDO 24X13OZ" }]))[0].match;
  assert.ok(tamarindo.upc, "Jarritos tamarind 370ml is in the catalog");
  assert.match(String(tamarindo.matched_name || tamarindo.brand), /tamarind/i);

  const volt = (await matchInvoiceItems([{ item_name: "VOLT BLUE ENERGY BLUEBERRY 15X16 OZ" }]))[0].match;
  assert.equal(volt.upc, "7503027753650");

  const mineragua = (await matchInvoiceItems([{ item_name: "JARRITO AGUA MINERAL 24X12.5OZ" }]))[0].match;
  assert.ok(mineragua.upc);
  assert.match(String(mineragua.matched_name || ""), /mineragua|mineral/i);

  const cherry = (await matchInvoiceItems([{ item_name: "ELECTROLIT BEBIDA CHERRY ICE 12/625 ML" }]))[0].match;
  assert.ok(cherry.upc, "Electrolit Cherry Ice exists in the catalog even when size is blank");
  assert.match(String(cherry.matched_name || ""), /cherry/i);

  const foco = (await matchInvoiceItems([{ item_name: "FOCO COCO QUEMADO 24/17.6OZ" }]))[0].match;
  assert.ok(foco.upc);
  assert.match(String(foco.matched_name || ""), /roast|quemado|coconut/i);

  const sprite = (await matchInvoiceItems([{ item_name: "SPRITE MEXICANO 24X500 OZ MEDIO LITRO" }]))[0].match;
  assert.ok(sprite.upc, "Sprite 500ml exists; medio litro must not parse as 500oz");

  const vive = (await matchInvoiceItems([{ item_name: "VIVE 100% ORIGINAL VERDE BEBIDA ENERGETICA 24/16.09 OZ" }]))[0].match;
  assert.equal(vive.upc, "7702354253769");

  const mora = (await matchInvoiceItems([{ item_name: "VIVE 100% MORA-AZUL BEBIDA ENERGETICA 24/16.09 OZ" }]))[0].match;
  assert.match(String(mora.matched_name || ""), /blue|mora/i);
});

test.after(async () => {
  await pool.end();
});
