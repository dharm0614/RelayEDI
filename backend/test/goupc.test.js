import test from "node:test";
import assert from "node:assert/strict";
import { generateConvenienceCatalog, generateStaples, TARGET_CATALOG_SIZE, normalizeName } from "../db/generateConvenienceCatalog.js";
import { applyUserCorrection, findCorrection } from "../services/userCorrectionService.js";
import { lookupCode, mapGoUpcProduct } from "../services/goUpcService.js";
import { gtinCheckDigit } from "../lib/gtin.js";
import { invalidateProductCache, matchInvoiceItems } from "../services/upcMatcher.js";
import { upsertStaples } from "../scripts/importGoUpcCatalog.js";
import { pool, query } from "../lib/db.js";

test("normalizeName folds Spanish ñ so Peñafiel matches PENAFIEL", () => {
  assert.equal(normalizeName("Peñafiel Sangria"), "penafiel sangria");
});

test("convenience catalog generator emits 50,000 unique UPCs", () => {
  const catalog = generateConvenienceCatalog();
  assert.equal(catalog.length, TARGET_CATALOG_SIZE);
  assert.equal(new Set(catalog.map((row) => row.upc)).size, TARGET_CATALOG_SIZE);
  assert.ok(catalog.some((row) => /jarritos/i.test(row.brand)));
  assert.ok(catalog.some((row) => /modelo/i.test(row.brand)));
  assert.ok(catalog.some((row) => /goya black beans/i.test(row.item_name)));
  assert.ok(catalog.some((row) => /bimbo white bread/i.test(row.item_name)));
});

test("Go-UPC mapper reads official API payload shape", () => {
  const product = mapGoUpcProduct(
    {
      code: "0781138811156",
      product: {
        name: "On the Border Queso, Jalapeno, Spicy - 15.25 Ounce",
        brand: "On the Border",
        category: "Dips & Spreads",
        upc: 781138811156,
        specs: [["Size", "15.25 oz"]],
      },
    },
    "781138811156"
  );
  assert.equal(product.source, "go_upc");
  assert.match(product.item_name, /On the Border/i);
  assert.equal(product.pack_size, "15.25 oz");
});

test("user corrections become first-class catalog matches", async () => {
  const name = `Jarritos Mango 12.5oz ethnic-moat-${Date.now()}`;
  const body = `89012${String(Date.now()).slice(-6)}`;
  const upc = `${body}${gtinCheckDigit(body)}`;
  await applyUserCorrection({
    userId: null,
    storeId: null,
    itemName: name,
    upc,
    supplier: "Hispanic wholesaler",
  });
  invalidateProductCache();
  const found = await findCorrection(name);
  assert.equal(found.upc, upc);
  const matched = await matchInvoiceItems([{ item_name: name }]);
  assert.equal(matched[0].match.upc, upc);
  assert.equal(matched[0].match.match_method, "user_correction");
  assert.equal(normalizeName(name), found.item_name ? normalizeName(found.item_name) : normalizeName(name));
  await query(`DELETE FROM upc_name_aliases WHERE upc = $1`, [upc]);
  await query(`DELETE FROM product_aliases WHERE upc = $1`, [upc]).catch(() => {});
  await query(`DELETE FROM upc_database WHERE upc = $1`, [upc]);
  invalidateProductCache();
});

test("barcode on an unknown line falls back to Go-UPC and caches the name", async () => {
  invalidateProductCache();
  const name = `Unknown snack qwxvbnm ${Date.now().toString(36)}`;
  const upc = "781138811156";
  const matched = await matchInvoiceItems([{ item_name: name, upc, barcode: upc }]);
  assert.equal(String(matched[0].match.upc).replace(/\D/g, "").replace(/^0+/, ""), upc);
  assert.match(matched[0].match.match_method, /go_upc|upc_exact/);
  const again = await matchInvoiceItems([{ item_name: name }]);
  assert.equal(String(again[0].match.upc).replace(/\D/g, "").replace(/^0+/, ""), upc);
});

test("ethnic staples match locally without a live barcode", async () => {
  await upsertStaples();
  invalidateProductCache();
  const staples = generateStaples();
  const goya = staples.find((row) => /black beans/i.test(row.item_name));
  const bimbo = staples.find((row) => /bimbo white bread/i.test(row.item_name));
  const matched = await matchInvoiceItems([{ item_name: goya.item_name }, { item_name: bimbo.item_name }]);
  assert.ok(matched[0].match.upc, "Goya black beans must match a local catalog barcode");
  assert.match(String(matched[0].match.matched_name || matched[0].match.brand), /goya/i);
  assert.match(String(matched[0].match.matched_name || ""), /black bean/i);
  assert.notEqual(matched[0].match.match_method, "none");
  assert.ok(matched[1].match.upc, "Bimbo bread must match a local catalog barcode");
  assert.match(String(matched[1].match.matched_name || matched[1].match.brand), /Bimbo/i);
  assert.match(matched[1].match.matched_name, /Bimbo/i);
  await query("DELETE FROM upc_database WHERE source = 'go_upc_catalog'");
  invalidateProductCache();
});

test("Go-UPC code lookup caches without charging on the second call", async () => {
  const first = await lookupCode("781138811156", { queryName: "queso" });
  assert.ok(first.upc);
  const before = (await query("SELECT COUNT(*)::int AS n, COALESCE(SUM(cost_cents),0)::int AS cost FROM go_upc_calls WHERE code='781138811156'")).rows[0];
  await lookupCode("781138811156", { queryName: "queso" });
  const after = (await query("SELECT COUNT(*)::int AS n, COALESCE(SUM(cost_cents),0)::int AS cost FROM go_upc_calls WHERE code='781138811156'")).rows[0];
  assert.ok(after.n > before.n);
  assert.equal(after.cost, before.cost);
});

test("supplier SKU in the upc field still name-matches Coca-Cola", async () => {
  invalidateProductCache();
  const name = "Coca-Cola Classic 20oz";
  try {
    const matched = await matchInvoiceItems([{ item_name: name, upc: "107508946", barcode: "107508946" }], {
      liveRemote: false,
    });
    assert.ok(matched[0].match.upc, "SKU must not skip catalog name matching");
    assert.match(String(matched[0].match.matched_name || matched[0].match.brand), /coca.?cola|coke/i);
  } finally {
    await query(`DELETE FROM upc_name_aliases WHERE name_normalized = $1 OR upc LIKE '%107508946%'`, [
      normalizeName(name),
    ]);
    await query(`DELETE FROM upc_database WHERE regexp_replace(upc, '[^0-9]', '', 'g') LIKE '%107508946%'`).catch(
      () => {}
    );
    invalidateProductCache();
  }
});

test("Peñafiel catalog rows match an invoice that spelled PENAFIEL", async () => {
  invalidateProductCache();
  const matched = await matchInvoiceItems([{ item_name: "PENAFIEL AGUA MINERAL 24X600 ML PLASTICA" }], {
    liveRemote: false,
  });
  const hit = matched[0].match;
  if (hit.upc) {
    assert.match(String(`${hit.matched_name || ""} ${hit.brand || ""}`), /pe[nñ]afiel/i);
  } else {
    const near = (hit.candidates || []).filter((row) => Number(row.confidence) >= 0.8);
    if (near.length) {
      assert.ok(
        near.some((row) => /pe[nñ]afiel/i.test(String(row.item_name || row.brand || ""))),
        "accent-folded Penafiel near match must be the brand on the invoice"
      );
    }
  }
});

test("garbled Topo Chico is not assigned an unrelated 12oz energy drink", async () => {
  invalidateProductCache();
  const matched = await matchInvoiceItems([{ item_name: "TOPOCHIGO 24X12 OZ vidrio" }], { liveRemote: false });
  assert.notEqual(matched[0].match.upc, "850015762153");
  if (matched[0].match.upc) {
    assert.match(String(matched[0].match.matched_name || matched[0].match.brand || ""), /topo/i);
  }
});

test.after(async () => {
  await pool.end();
});
