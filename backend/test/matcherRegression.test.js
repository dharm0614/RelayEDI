import test from "node:test";
import assert from "node:assert/strict";
import { pool, query } from "../lib/db.js";
import { gtinCheckDigit } from "../lib/gtin.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { invalidateProductCache, matchInvoiceItems } from "../services/upcMatcher.js";
import {
  MEXICO_CENTRAL_MIN_RATE,
  VAPE_INVOICE_MIN_RATE,
  VAPE_INVOICE_50_MIN_RATE,
  brandVariantResults,
  flavorAliasResults,
  runEdgeCaseTests,
  runMexicoCentralRegression,
  runSelfMatchSample,
  runVapeInvoice50Regression,
  runVapeInvoiceRegression,
  sizeEquivalenceResults,
} from "../scripts/matcherRegression.js";

test("size equivalences work both ways (16.9oz ↔ 500ml, 1.5L ↔ 50.7oz)", () => {
  const rows = sizeEquivalenceResults();
  const failed = rows.filter((row) => !row.ok);
  assert.equal(failed.length, 0, JSON.stringify(failed));
});

test("flavor aliases work both ways (fresa ↔ strawberry, toronja ↔ grapefruit)", () => {
  const rows = flavorAliasResults();
  const failed = rows.filter((row) => !row.ok);
  assert.equal(failed.length, 0, JSON.stringify(failed));
});

test("brand variants are recognized (Coca-Cola ↔ Cocacola ↔ Coke)", () => {
  const rows = brandVariantResults();
  const failed = rows.filter((row) => !row.ok);
  assert.equal(failed.length, 0, JSON.stringify(failed));
});

test("Mexico Central invoice holds at least 82.7% match rate", async () => {
  const mexico = await runMexicoCentralRegression();
  assert.ok(
    mexico.rate + 1e-9 >= MEXICO_CENTRAL_MIN_RATE,
    `match rate ${mexico.rate_pct}% dropped below 82.7% (${mexico.matched}/${mexico.total} via ${mexico.source})`
  );
  assert.equal(mexico.unexpected.length, 0, JSON.stringify(mexico.unexpected));
  assert.equal(mexico.misses.length, 0, JSON.stringify(mexico.misses));
});

test("vape invoice of 10 common devices holds at least 90% match rate", async () => {
  const vapes = await runVapeInvoiceRegression();
  assert.ok(
    vapes.rate + 1e-9 >= VAPE_INVOICE_MIN_RATE,
    `vape match rate ${vapes.rate_pct}% dropped below 90% (${vapes.matched}/${vapes.total}): ${JSON.stringify(vapes.misses)}`
  );
});

test("vape invoice of 50 SKUs holds at least 95% match rate", async () => {
  const vapes = await runVapeInvoice50Regression();
  assert.ok(vapes.total >= 50, `need 50 vape invoice lines, got ${vapes.total}`);
  assert.ok(
    vapes.rate + 1e-9 >= VAPE_INVOICE_50_MIN_RATE,
    `vape-50 match rate ${vapes.rate_pct}% dropped below 95% (${vapes.matched}/${vapes.total}): ${JSON.stringify(vapes.misses)}`
  );
});

test("a unique catalog row matches itself at 100%", async () => {
  const body = "84999128008";
  const upc = `${body}${gtinCheckDigit(body)}`;
  const name = "ZZSELFMATCH Nectar Mango 500ml";
  await query(
    `INSERT INTO upc_database (upc, item_name, brand, size, pack_size, flavor, category, source, weight, name_normalized)
     VALUES ($1,$2,'Zzselfmatch','500ml','500ml','mango','Beverages','curated', 80, $3)
     ON CONFLICT (upc) DO UPDATE SET item_name = EXCLUDED.item_name, size = EXCLUDED.size, flavor = EXCLUDED.flavor`,
    [upc, name, normalizeName(name)]
  );
  invalidateProductCache();
  try {
    const hit = (await matchInvoiceItems([{ item_name: name, size: "500ml" }], { liveRemote: false }))[0].match;
    assert.equal(hit.upc, upc);
  } finally {
    await query(`DELETE FROM upc_name_aliases WHERE upc = $1`, [upc]);
    await query(`DELETE FROM product_aliases WHERE upc = $1`, [upc]).catch(() => {});
    await query(`DELETE FROM upc_database WHERE upc = $1`, [upc]);
    invalidateProductCache();
  }
});

test("Hispanic beverage catalog sample self-matches at least half the rows", async () => {
  const result = await runSelfMatchSample({ limit: 8 });
  assert.ok(result.scanned >= 1, "need at least one Hispanic beverage catalog row");
  const rate = (result.scanned - result.failures.length) / result.scanned;
  assert.ok(
    rate >= 0.5,
    `self-match rate ${(rate * 100).toFixed(1)}% on ${result.scanned} rows: ${JSON.stringify(result.failures.slice(0, 8))}`
  );
});

test("edge cases: null size, empty fields, false positives", async () => {
  const edges = await runEdgeCaseTests();
  const failed = edges.results.filter((row) => !row.pass);
  assert.equal(failed.length, 0, JSON.stringify(failed));
});

test.after(async () => {
  await pool.end();
});
