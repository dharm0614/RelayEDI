import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool, query } from "../lib/db.js";
import { gtinCheckDigit, isValidGtin } from "../lib/gtin.js";
import { parseBarcodeExtractJson } from "../services/gapBarcodeExtractService.js";
import {
  extractGtinsFromText,
  flavorsCompatible,
  gapKey,
  isSectionHeader,
  productWithPrintedSize,
  searchAndResolveGap,
  searchQueryFor,
  verifyCandidate,
} from "../services/gapWebSearchService.js";
import { applyBarcodeCorrection, recordBarcodeConfirmation } from "../services/userCorrectionService.js";
import { invalidateProductCache } from "../services/upcMatcher.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function ensureGapTables() {
  const sql = fs.readFileSync(path.join(__dirname, "../db/migrations/018_gap_filler.sql"), "utf8");
  await query(sql);
}

function makeUpc(body = "85019998887") {
  const digits = String(body).replace(/\D/g, "");
  const upc = `${digits}${gtinCheckDigit(digits)}`;
  assert.equal(isValidGtin(upc), true);
  return upc;
}

test("a web hit of the wrong product type is never accepted", () => {
  const bluRay = {
    upc: "786936893601",
    item_name: "Disney Black Panther: Wakanda Forever (4K/UHD + Blu-ray + Digital)",
    brand: "Disney",
    category: "Film & Television DVDs",
  };
  const chews = {
    upc: "072799931964",
    item_name: "LEMON RASPBERRY ORANGE STRAWBERRY FRUIT CHEWS",
    brand: "Mamba",
    category: "Grocery",
  };
  const wrongPack = {
    upc: "787188874769",
    item_name: "Supplements Rhino 69 Iron Man Single Pill 30000k",
    brand: "Supplements",
    category: "Vitamins & Supplements",
  };
  assert.equal(verifyCandidate("PILL BLACK PANTHER 2PK-10000K (24CT)", null, bluRay).reason, "product_type_mismatch");
  assert.equal(verifyCandidate("PILL BLACK MAMBA 2PK (24CT)", null, chews).reason, "product_type_mismatch");
  assert.equal(verifyCandidate("PILL RHINO 69 MARVEL EDITION ANT-MAN 2PK (24CT)", null, wrongPack).reason, "pack_count_mismatch");
});

test("a same-type candidate with the same pack count still passes", () => {
  const ok = verifyCandidate("PILL RHINO 69 EXTREME 2PK (24CT)", null, {
    upc: "640791521973",
    item_name: "Rhino 69 Extreme 9000 2PK",
    brand: "Rhino 69",
    category: "Vitamins & Supplements",
  });
  assert.equal(ok.ok, true);
});

test("gap filler tables exist after migration 018", async () => {
  await ensureGapTables();
  const tables = (
    await query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1)`,
      [["catalog_gaps", "gap_web_searches", "gap_barcode_extracts", "supplier_catalog_requests", "barcode_confirmations"]]
    )
  ).rows.map((row) => row.table_name);
  for (const name of ["catalog_gaps", "gap_web_searches", "gap_barcode_extracts", "supplier_catalog_requests", "barcode_confirmations"]) {
    assert.ok(tables.includes(name), `missing ${name}`);
  }
});

test("web search query is product + size + UPC barcode", () => {
  assert.equal(searchQueryFor("Jumex fresa", "16.9oz"), "Jumex fresa 16.9oz UPC barcode");
  assert.match(searchQueryFor("JUMEX LATA FRESA 12X16.9oz"), /Jumex|JUMEX/i);
  assert.match(searchQueryFor("JUMEX LATA FRESA 12X16.9oz"), /16\.9oz/i);
});

test("section headers are not searched", () => {
  assert.equal(isSectionHeader("ABARROTES"), true);
  assert.equal(isSectionHeader("DULCERIA"), true);
  assert.equal(isSectionHeader("SODAS"), true);
  assert.equal(isSectionHeader("DULCERIA", "1oz"), true);
  assert.equal(isSectionHeader("SODAS", "7.05oz"), true);
  assert.equal(isSectionHeader("JUMEX FRESA 16.9oz"), false);
  assert.equal(isSectionHeader("ABARROTES 16.9oz"), false);
});

test("gap keys collapse pack counts for the same product and size", () => {
  assert.equal(gapKey("JUMEX FRESA 12X16.9oz", "16.9oz"), gapKey("Jumex fresa 16.9oz", "16.9oz"));
});

test("parser pulls valid GTINs from search HTML and grouped UPC text", () => {
  const html = `
    <a href="https://example.com">Jumex Strawberry Banana 16.9 oz UPC 7501013100990</a>
    <span>also 0-49000-00634-6 on a Coke line</span>
    <p>ignore SKU 107508946</p>
  `;
  const codes = extractGtinsFromText(html);
  assert.ok(codes.includes("7501013100990"));
  assert.ok(codes.includes("049000006346"));
  assert.equal(codes.includes("107508946"), false);
});

test("vision barcode JSON parser copies codes and skips junk", () => {
  const rows = parseBarcodeExtractJson(`
    {"barcodes":[
      {"code":"7501013100990","near_text":"JUMEX COCO PINA 16.9oz"},
      {"code":"123","near_text":"SKU"},
      {"code":"0-49000-00634-6","near_text":"COKE"}
    ]}
  `);
  assert.ok(rows.some((row) => row.code === "7501013100990"));
  assert.equal(rows.some((row) => row.code === "123"), false);
});

test("a published Mexican GTIN with no catalog size uses the invoice size", () => {
  const check = verifyCandidate("SABRITAS CHEETOS COLMILLO GRANDE 16/100 grmas", "100g", {
    upc: "7500478044207",
    item_name: "Colmillos",
    brand: "Cheetos",
    size: null,
  });
  assert.equal(check.ok, true);
  assert.equal(check.catalogSize, "100g");
  assert.equal(productWithPrintedSize({ upc: "7500478044207", item_name: "Colmillos" }, "100g").size, "100g");
});

test("web-search verifier rejects the 11.3oz Jumex can for a 16.9oz fresa line", () => {
  const check = verifyCandidate("Jumex fresa 16.9oz", "16.9oz", {
    upc: "072878122504",
    item_name: "Jumex Mango Nectar 11.3oz",
    brand: "Jumex",
    size: "11.3oz",
  });
  assert.equal(check.ok, false);
  assert.equal(check.reason, "size_mismatch");
});

test("web-search verifier rejects a serving size of 1 cup for a 16.9oz line", () => {
  const check = verifyCandidate("Jumex durazno 16.9oz", "16.9oz", {
    upc: "076406668106",
    item_name: "PEACH NECTAR FROM CONCENTRATE, PEACH NECTAR",
    brand: "Jumex",
    size: "1cups",
    pack_size: "1 cup",
  });
  assert.equal(check.ok, false);
});

test("web-search verifier rejects a mango GTIN for a strawberry-banana line", () => {
  const check = verifyCandidate("Jumex fresa banana 16.9oz", "16.9oz", {
    upc: "7501013100990",
    item_name: "Jumex Coconut Pineapple Nectar 500ml",
    brand: "Jumex",
    size: "500ml",
  });
  assert.equal(check.ok, false);
  assert.equal(flavorsCompatible("Jumex fresa banana", "Jumex strawberry banana 500ml"), true);
});

test("Open Food Facts search hit with matching size is stored and returned", async () => {
  await ensureGapTables();
  const upc = makeUpc("85014443321");
  await query(`DELETE FROM upc_database WHERE upc = $1`, [upc]);
  const fetchImpl = async (url) => {
    if (String(url).includes("openfoodfacts") && String(url).includes("search")) {
      return {
        ok: true,
        status: 200,
        text: JSON.stringify({
          products: [
            {
              code: upc,
              product_name: "Jumex Strawberry Banana Nectar 500ml",
              brands: "Jumex",
              quantity: "500 ml",
            },
          ],
        }),
      };
    }
    return { ok: true, status: 200, text: "<html></html>" };
  };
  const result = await searchAndResolveGap({
    itemName: "Jumex fresa banana 16.9oz",
    size: "16.9oz",
    fetchImpl,
  });
  assert.equal(result.accepted?.upc, upc);
  const stored = (await query(`SELECT upc, size, source FROM upc_database WHERE upc = $1`, [upc])).rows[0];
  assert.ok(stored);
  assert.equal(stored.source, "open_food_facts");
  await query(`DELETE FROM upc_database WHERE upc = $1`, [upc]);
  await query(`DELETE FROM upc_name_aliases WHERE upc = $1`, [upc]).catch(() => {});
});

test("a confirmed barcode immediately rematches other stores; 3 stores promote to user_verified", async () => {
  await ensureGapTables();
  const upc = makeUpc("85015556667");
  const name = `GapFill Scan Widget ${Date.now()}`;
  const org = (await query(`SELECT id FROM organizations ORDER BY id LIMIT 1`)).rows[0];
  assert.ok(org, "need an organization");
  const stores = [];
  for (let i = 0; i < 3; i += 1) {
    const row = (
      await query(
        `INSERT INTO stores (organization_id, name, pos_system, subscription_status)
         VALUES ($1,$2,'modisoft','active') RETURNING *`,
        [org.id, `Gap fill store ${Date.now()}-${i}`]
      )
    ).rows[0];
    stores.push(row);
  }
  const invoice = (
    await query(
      `INSERT INTO invoices (store_id, supplier_name, invoice_number, processing_status)
       VALUES ($1,'Test Supplier','GF-1','ready') RETURNING *`,
      [stores[0].id]
    )
  ).rows[0];
  const item = (
    await query(
      `INSERT INTO invoice_items (invoice_id, item_name, product_size, quantity, unit_price)
       VALUES ($1,$2,'16.9oz',1,1) RETURNING *`,
      [invoice.id, name]
    )
  ).rows[0];
  const otherInvoice = (
    await query(
      `INSERT INTO invoices (store_id, supplier_name, invoice_number, processing_status)
       VALUES ($1,'Test Supplier','GF-2','ready') RETURNING *`,
      [stores[2].id]
    )
  ).rows[0];
  const otherItem = (
    await query(
      `INSERT INTO invoice_items (invoice_id, item_name, product_size, quantity, unit_price)
       VALUES ($1,$2,'16.9oz',1,1) RETURNING *`,
      [otherInvoice.id, name]
    )
  ).rows[0];

  await query(`DELETE FROM upc_database WHERE upc = $1`, [upc]);
  await query(`DELETE FROM barcode_confirmations WHERE upc = $1`, [upc]).catch(() => {});

  const first = await applyBarcodeCorrection({
    storeId: stores[0].id,
    orgId: org.id,
    invoiceId: invoice.id,
    item,
    upc,
  });
  assert.equal(first.stores, 1);
  assert.equal(first.promoted, false);
  const afterFirst = (await query(`SELECT matched_upc FROM invoice_items WHERE id = $1`, [otherItem.id])).rows[0];
  assert.equal(String(afterFirst.matched_upc), upc);

  await applyBarcodeCorrection({
    storeId: stores[1].id,
    orgId: org.id,
    item: { ...item, id: null },
    upc,
  });
  const third = await applyBarcodeCorrection({
    storeId: stores[2].id,
    orgId: org.id,
    invoiceId: otherInvoice.id,
    item: otherItem,
    upc,
  });
  assert.equal(third.stores >= 3, true);
  assert.equal(third.promoted, true);
  invalidateProductCache();
  const rematched = (await query(`SELECT matched_upc, match_method FROM invoice_items WHERE id = $1`, [otherItem.id])).rows[0];
  assert.equal(String(rematched.matched_upc), upc);

  const catalog = (await query(`SELECT source FROM upc_database WHERE upc = $1`, [upc])).rows[0];
  assert.equal(catalog.source, "user_verified");

  await query(`DELETE FROM invoice_items WHERE invoice_id = ANY($1)`, [[invoice.id, otherInvoice.id]]);
  await query(`DELETE FROM invoices WHERE id = ANY($1)`, [[invoice.id, otherInvoice.id]]);
  await query(`DELETE FROM barcode_confirmations WHERE upc = $1`, [upc]);
  await query(`DELETE FROM upc_submissions WHERE upc = $1 OR submitted_upc = $1`, [upc]).catch(() => {});
  await query(`DELETE FROM user_contributions WHERE upc = $1`, [upc]).catch(() => {});
  await query(`DELETE FROM upc_name_aliases WHERE upc = $1`, [upc]).catch(() => {});
  await query(`DELETE FROM upc_database WHERE upc = $1`, [upc]);
  await query(`DELETE FROM stores WHERE id = ANY($1)`, [stores.map((row) => row.id)]);
});

test("same store cannot double-count a barcode confirmation", async () => {
  await ensureGapTables();
  const upc = makeUpc("85016667778");
  const store = (await query(`SELECT id FROM stores ORDER BY id LIMIT 1`)).rows[0];
  await query(`DELETE FROM barcode_confirmations WHERE upc = $1`, [upc]).catch(() => {});
  const first = await recordBarcodeConfirmation({
    storeId: store.id,
    productName: "Jumex fresa 16.9oz",
    size: "16.9oz",
    upc,
  });
  const second = await recordBarcodeConfirmation({
    storeId: store.id,
    productName: "Jumex fresa 16.9oz",
    size: "16.9oz",
    upc,
  });
  assert.equal(first.stores, 1);
  assert.equal(second.stores, 1);
  await query(`DELETE FROM barcode_confirmations WHERE upc = $1`, [upc]);
});

test.after(async () => {
  await pool.end();
});
