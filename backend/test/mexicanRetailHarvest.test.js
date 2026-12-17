import test from "node:test";
import assert from "node:assert/strict";
import zlib from "zlib";
import { gtinCheckDigit, isValidGtin } from "../lib/gtin.js";
import {
  extractJsonLdProducts,
  extractPageProducts,
  extractRetailerProductUrls,
  extractTextFromOfficeZip,
  gtinFromMercadoLibreItem,
  harvestAgreesWithQuery,
  imageOcrCandidate,
  listingImageCatalogDescription,
  mapMercadoLibreHit,
  parseImporterCatalogText,
  pathAllowedByRobots,
  scoreHarvestHit,
  shouldWriteLive,
  uniqueSeedQueries,
  usableSeedName,
} from "../lib/mexicanRetailHarvest.js";
import { pool, query } from "../lib/db.js";
import { upsertHarvestProduct, applyHarvestHits, searchMercadoLibre, parseHarvestVisionJson, collectSeedQueries } from "../services/mexicanRetailHarvestService.js";

function makeUpc(body = "750101310099") {
  const digits = String(body).replace(/\D/g, "");
  const upc = digits.length === 13 && isValidGtin(digits) ? digits : `${digits}${gtinCheckDigit(digits)}`;
  assert.equal(isValidGtin(upc), true, upc);
  return upc;
}

test("Mercado Libre item attributes yield a GTIN and skip listings without one", () => {
  const jumex = {
    id: "MLM1",
    title: "Jumex Néctar de Mango 500ml",
    attributes: [
      { id: "BRAND", value_name: "Jumex" },
      { id: "GTIN", value_name: "7501013100990" },
      { id: "NET_CONTENT", value_name: "500 ml" },
    ],
    pictures: [{ secure_url: "https://example.com/j.jpg" }],
  };
  assert.equal(gtinFromMercadoLibreItem(jumex), "7501013100990");
  const mapped = mapMercadoLibreHit(jumex, "JUMEX LATA MANGO 12X16.9oz");
  assert.equal(mapped.upc, "7501013100990");
  assert.equal(mapped.source, "mercadolibre");
  assert.match(mapped.size, /500\s*ml/i);
  assert.equal(mapMercadoLibreHit({ title: "Jumex mango", attributes: [] }, "Jumex").skipped, "no_gtin");
});

test("JSON-LD and embedded product JSON expose gtin13", () => {
  const html = `<script type="application/ld+json">{"@type":"Product","name":"Jarritos Tamarindo 370ml","gtin13":"7501013100990","brand":{"name":"Jarritos"}}</script>
    <div data-product='{"name":"Jumex Mango 500ml","gtin13":"7501013100990","brand":"Jumex"}'></div>`;
  const rows = extractJsonLdProducts(html);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].upc, "7501013100990");
  assert.match(rows[0].item_name, /Jarritos/i);
  const page = extractPageProducts(html, "retailer_mx:walmart_mx");
  assert.ok(page.some((row) => row.upc === "7501013100990"));
  assert.equal(page[0].source, "retailer_mx:walmart_mx");
});

test("robots.txt Disallow blocks retailer search paths", () => {
  const robots = `User-agent: *\nDisallow: /search\nAllow: /ip`;
  assert.equal(pathAllowedByRobots(robots, "/search"), false);
  assert.equal(pathAllowedByRobots(robots, "/ip/jumex-mango"), true);
});

test("retailer search HTML yields same-host product URLs only", () => {
  const html = `
    <a href="/search?q=jumex">search</a>
    <a href="https://www.walmart.com.mx/ip/jumex-mango/123456">product</a>
    <a href="https://other.example/ip/nope">other host</a>
  `;
  const urls = extractRetailerProductUrls(html, "https://www.walmart.com.mx/search?q=jumex");
  assert.equal(urls.length, 1);
  assert.match(urls[0], /walmart.com.mx\/ip\//);
});

test("importer catalog text copies nearby names for valid GTINs only", () => {
  const text = `
    Jumex Nectar Mango 500ml 7501013100990
    junk sku 12345
    Invalid checksum 090478410021
  `;
  const rows = parseImporterCatalogText(text, "vilore");
  assert.ok(rows.some((row) => row.upc === "7501013100990"));
  assert.ok(rows.every((row) => isValidGtin(row.upc)));
  assert.ok(rows.some((row) => /jumex/i.test(row.item_name)));
  assert.equal(rows[0].source, "importer:vilore");
});

test("office zip XML dumps GTINs for importer spreadsheets", () => {
  const xml = Buffer.from(`<?xml version="1.0"?><t>Jumex Mango 500ml 7501013100990</t>`);
  const name = Buffer.from("xl/sharedStrings.xml");
  const deflated = zlib.deflateRawSync(xml);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(8, 8);
  header.writeUInt32LE(deflated.length, 18);
  header.writeUInt32LE(xml.length, 22);
  header.writeUInt16LE(name.length, 26);
  header.writeUInt16LE(0, 28);
  const zip = Buffer.concat([header, name, deflated]);
  const extracted = extractTextFromOfficeZip(zip);
  assert.match(extracted, /7501013100990/);
  const rows = parseImporterCatalogText(extracted, "diaz_foods");
  assert.ok(rows.some((row) => row.upc === "7501013100990"));
});

test("wrong size or flavor is rejected and two sources raise confidence", () => {
  const upc = "7501013100990";
  const mango = { upc, item_name: "Jumex Mango Nectar 500ml", brand: "Jumex", size: "500ml", source: "mercadolibre" };
  assert.equal(harvestAgreesWithQuery("JUMEX LATA FRESA 16.9oz", "16.9oz", mango).reason, "flavor_mismatch");
  assert.equal(harvestAgreesWithQuery("JUMEX LATA MANGO 11.3oz", "11.3oz", mango).reason, "size_mismatch");
  const ok = scoreHarvestHit({ queryName: "JUMEX LATA MANGO 16.9oz", querySize: "16.9oz", hit: mango, sourceCount: 2 });
  assert.equal(ok.ok, true);
  assert.ok(ok.confidence >= 0.75);
  assert.equal(shouldWriteLive(ok), true);
  const ocr = scoreHarvestHit({
    queryName: "JUMEX LATA MANGO 16.9oz",
    querySize: "16.9oz",
    hit: { ...mango, source: "image_ocr", upc },
    sourceCount: 1,
  });
  assert.equal(shouldWriteLive(ocr), false);
  const listing = scoreHarvestHit({
    queryName: "JUMEX LATA MANGO 16.9oz",
    querySize: "16.9oz",
    hit: {
      ...mango,
      source: "listing_image",
      confirmed: true,
      listing_url: "https://articulo.mercadolibre.com.mx/A",
      image_url: "https://http2.mlstatic.com/a.jpg",
    },
    sourceCount: 2,
  });
  assert.equal(shouldWriteLive(listing), true);
  assert.match(
    listingImageCatalogDescription(
      { source: "listing_image", listing_url: "https://articulo.mercadolibre.com.mx/A", image_url: "https://http2.mlstatic.com/a.jpg", confirm_reason: "two_images" },
      listing.confidence
    ),
    /listing_image \| https:\/\/articulo\.mercadolibre/
  );
});

test("image OCR last resort stays off the live table unless name and size match", () => {
  const match = imageOcrCandidate({
    code: "7501013100990",
    visibleName: "Jumex Mango 500ml",
    visibleSize: "500ml",
    queryName: "JUMEX LATA MANGO 16.9oz",
    querySize: "16.9oz",
  });
  assert.equal(match.ok, true);
  assert.equal(match.hit.source, "image_ocr");
  assert.equal(shouldWriteLive(match), false);
  const wrong = imageOcrCandidate({
    code: "7501013100990",
    visibleName: "Jumex Fresa 500ml",
    visibleSize: "500ml",
    queryName: "JUMEX LATA MANGO 16.9oz",
    querySize: "16.9oz",
  });
  assert.equal(wrong.ok, false);
  assert.equal(parseHarvestVisionJson('{"barcodes":[{"code":"7501013100990","visible_name":"Jumex Mango"}]}').length, 1);
});

test("seed names skip numeric junk", () => {
  assert.equal(usableSeedName("1.5870000123977661"), false);
  assert.equal(usableSeedName("0% Light Milk"), true);
  assert.equal(usableSeedName("Jumex"), true);
});

test("seed queries drop section headers and collapse duplicates", () => {
  const rows = uniqueSeedQueries([
    { name: "ABARROTES", origin: "catalog_gaps" },
    { name: "JUMEX LATA MANGO 12X16.9oz", size: "16.9oz", origin: "unmatched_invoice" },
    { name: "Jumex lata mango 16.9oz", size: "16.9oz", origin: "catalog_750" },
  ]);
  assert.equal(rows.length, 1);
  assert.match(rows[0].query, /Jumex|JUMEX/i);
  assert.equal(rows[0].origin, "unmatched_invoice");
});

test("GAPS_ONLY harvest seeds stay on catalog_gaps", async () => {
  const rows = await collectSeedQueries({ limit: 50, gapsOnly: true });
  assert.ok(rows.every((row) => row.origin === "catalog_gaps"));
});

test("mocked Mercado Libre search skips listings without a GTIN", async () => {
  process.env.MEXICAN_HARVEST_ML_MS = "0";
  const fetchImpl = async (url) => {
    if (String(url).includes("/sites/MLM/search")) {
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            results: [
              { id: "MLM-SKIP", title: "Jumex no code" },
              { id: "MLM-HIT", title: "Jumex Mango 500ml" },
            ],
          }),
      };
    }
    if (String(url).includes("/items/MLM-SKIP")) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ id: "MLM-SKIP", title: "Jumex no code", attributes: [] }) };
    }
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          id: "MLM-HIT",
          title: "Jumex Néctar de Mango 500ml",
          attributes: [
            { id: "BRAND", value_name: "Jumex" },
            { id: "GTIN", value_name: "7501013100990" },
            { id: "NET_CONTENT", value_name: "500 ml" },
          ],
        }),
    };
  };
  const { hits, errors } = await searchMercadoLibre("Jumex mango 500ml", { fetchImpl, itemLimit: 2, categories: ["MLM1403"] });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].upc, "7501013100990");
  assert.ok(errors.some((err) => err.skipped === "no_gtin"));
});

test("upsert never overwrites a user_correction catalog row", async () => {
  const upc = makeUpc("750199988880");
  await query(
    `INSERT INTO upc_database (upc, item_name, brand, size, category, source, weight, name_normalized)
     VALUES ($1,'Keep Me','UserBrand','500ml','Beverages','user_correction', 90, 'keep me')
     ON CONFLICT (upc) DO UPDATE SET source = 'user_correction', item_name = 'Keep Me'`,
    [upc]
  );
  const result = await upsertHarvestProduct(
    { upc, item_name: "Overwrite Jumex", brand: "Jumex", size: "500ml", source: "mercadolibre" },
    { queryName: "Jumex mango", confidence: 0.9, sources: ["mercadolibre"] }
  );
  assert.equal(result.skipped, "protected_source");
  const row = (await query(`SELECT item_name, source FROM upc_database WHERE upc = $1`, [upc])).rows[0];
  assert.equal(row.item_name, "Keep Me");
  assert.equal(row.source, "user_correction");
});

test("applyHarvestHits writes a live 750 GTIN and queues flavor mismatches", async () => {
  await query(`
    CREATE TABLE IF NOT EXISTS mexican_gtin_review (
      id SERIAL PRIMARY KEY,
      upc VARCHAR(32) NOT NULL,
      item_name TEXT NOT NULL,
      brand TEXT,
      size VARCHAR(80),
      source TEXT NOT NULL,
      query_name TEXT,
      confidence NUMERIC(4,3) NOT NULL DEFAULT 0,
      reject_reason TEXT,
      payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (upc, source, query_name)
    )
  `);
  const upc = "7501013100990";
  const report = { added: 0, updated: 0, bySource: {}, reasons: {} };
  const applied = await applyHarvestHits(
    { name: "JUMEX LATA MANGO 16.9oz", size: "16.9oz", query: "Jumex mango 16.9oz" },
    [{ upc, item_name: "Jumex Mango Nectar 500ml", brand: "Jumex", size: "500ml", source: "mercadolibre", sources: ["mercadolibre", "open_food_facts"] }],
    report
  );
  assert.ok(applied.added + report.updated >= 1);
  const again = await applyHarvestHits(
    { name: "JUMEX LATA MANGO 16.9oz", size: "16.9oz", query: "Jumex mango 16.9oz" },
    [{ upc, item_name: "Jumex Mango Nectar 500ml", brand: "Jumex", size: "500ml", source: "mercadolibre", sources: ["mercadolibre", "open_food_facts"] }],
    report
  );
  assert.equal(again.added, 0);
  assert.equal(again.updated, 1);
  const wrong = await applyHarvestHits(
    { name: "JUMEX LATA FRESA 16.9oz", size: "16.9oz", query: "Jumex fresa" },
    [{ upc, item_name: "Jumex Mango Nectar 500ml", brand: "Jumex", size: "500ml", source: "mercadolibre", sources: ["mercadolibre"] }],
    report
  );
  assert.ok(wrong.rejected >= 1);
  assert.equal(wrong.updated, 0, "flavor mismatch must not inherit earlier updated counts");
  const imageReport = { added: 0, updated: 0, bySource: {}, reasons: {} };
  const unconfirmed = await applyHarvestHits(
    { name: "JUMEX LATA MANGO 16.9oz", size: "16.9oz", query: "Jumex mango listing image" },
    [
      {
        upc: makeUpc("750102031234"),
        item_name: "Jumex Mango Nectar 500ml",
        brand: "Jumex",
        size: "500ml",
        source: "listing_image",
        listing_url: "https://articulo.mercadolibre.com.mx/A",
        image_url: "https://http2.mlstatic.com/a.jpg",
        confirmed: false,
      },
    ],
    imageReport
  );
  assert.equal(unconfirmed.added, 0);
  assert.equal(unconfirmed.updated, 0);
  assert.ok(unconfirmed.review >= 1);
  assert.equal(imageReport.reasons.unconfirmed_single_image, 1);
});

test("live harvest write rematches unmatched invoice lines and closes the catalog gap", async () => {
  await query(`
    CREATE TABLE IF NOT EXISTS catalog_gaps (
      id SERIAL PRIMARY KEY,
      gap_key VARCHAR(240) UNIQUE,
      product_name TEXT,
      size_text TEXT,
      brand TEXT,
      frequency INTEGER DEFAULT 1,
      status TEXT,
      resolved_upc TEXT,
      resolved_via TEXT,
      updated_at TIMESTAMPTZ DEFAULT NOW()
    )
  `);
  const upc = makeUpc("750188877760");
  const gapKeyVal = (await import("../services/gapWebSearchService.js")).gapKey("Harvest Rematch Cola", "500ml");
  await query(
    `INSERT INTO catalog_gaps (gap_key, product_name, size_text, status)
     VALUES ($1,'Harvest Rematch Cola','500ml','open')
     ON CONFLICT (gap_key) DO UPDATE SET status = 'open', resolved_upc = NULL`,
    [gapKeyVal]
  );
  const store = (await query(`SELECT id FROM stores ORDER BY id LIMIT 1`)).rows[0];
  assert.ok(store, "test db needs a store");
  const inv = (
    await query(
      `INSERT INTO invoices (store_id, supplier_name, invoice_number, processing_status)
       VALUES ($1,'Mexico Central','2000005-test','completed')
       RETURNING id`,
      [store.id]
    )
  ).rows[0];
  const item = (
    await query(
      `INSERT INTO invoice_items (invoice_id, item_name, product_size, quantity, unit_price)
       VALUES ($1,'Harvest Rematch Cola 500ml','500ml',1,1)
       RETURNING id`,
      [inv.id]
    )
  ).rows[0];
  const report = { added: 0, updated: 0, bySource: {}, reasons: {} };
  const applied = await applyHarvestHits(
    { name: "Harvest Rematch Cola", size: "500ml", query: "Harvest Rematch Cola 500ml", origin: "catalog_gaps" },
    [
      {
        upc,
        item_name: "Harvest Rematch Cola 500ml",
        brand: "Harvest",
        size: "500ml",
        source: "listing_image",
        confirmed: true,
        sources: ["listing_image", "open_food_facts"],
      },
    ],
    report
  );
  assert.ok(applied.added + applied.updated >= 1);
  const gap = (await query(`SELECT status, resolved_upc FROM catalog_gaps WHERE gap_key = $1`, [gapKeyVal])).rows[0];
  assert.equal(gap.status, "resolved");
  assert.equal(String(gap.resolved_upc), upc);
  const matched = (await query(`SELECT matched_upc FROM invoice_items WHERE id = $1`, [item.id])).rows[0];
  assert.equal(String(matched.matched_upc), upc);
});

test.after(async () => {
  await pool.end();
});
