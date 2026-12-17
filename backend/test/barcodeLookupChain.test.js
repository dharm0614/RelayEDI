import test from "node:test";
import assert from "node:assert/strict";
import { lookupBarcodeChain } from "../services/barcodeLookupChain.js";
import { mapKrogerProduct, krogerConfigured, searchKrogerProducts, US_RETAILER_HOSTS } from "../lib/usRetailHarvest.js";
import { listingImagePassEnabled } from "../services/listingImageHarvestService.js";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

test("US retailer hosts cover Walmart, HEB, and Target", () => {
  const ids = US_RETAILER_HOSTS.map((row) => row.id);
  assert.ok(ids.includes("walmart_us"));
  assert.ok(ids.includes("heb_us"));
  assert.ok(ids.includes("target"));
});

test("listing image harvest stays off unless explicitly enabled", () => {
  const prev = process.env.MEXICAN_HARVEST_LISTING_IMAGES;
  delete process.env.MEXICAN_HARVEST_LISTING_IMAGES;
  assert.equal(listingImagePassEnabled(), false);
  if (prev != null) process.env.MEXICAN_HARVEST_LISTING_IMAGES = prev;
});

test("Kroger product mapper keeps printed UPC and size", () => {
  const hit = mapKrogerProduct({
    upc: "072878122504",
    description: "Jumex Mango Nectar",
    brand: "Jumex",
    items: [{ size: "11.3 oz" }],
  });
  assert.equal(hit.upc, "072878122504");
  assert.match(hit.item_name, /Jumex/i);
  assert.equal(hit.source, "retailer_us:kroger");
});

test("Kroger is skipped without credentials", () => {
  assert.equal(krogerConfigured(), Boolean(process.env.KROGER_CLIENT_ID && process.env.KROGER_CLIENT_SECRET));
});

test("Kroger search returns a skip error and does not throw when credentials are missing", async () => {
  const prevId = process.env.KROGER_CLIENT_ID;
  const prevSecret = process.env.KROGER_CLIENT_SECRET;
  delete process.env.KROGER_CLIENT_ID;
  delete process.env.KROGER_CLIENT_SECRET;
  try {
    const result = await searchKrogerProducts("Jumex mango");
    assert.deepEqual(result.hits, []);
    assert.equal(result.errors[0].skipped, "kroger_no_credentials");
  } finally {
    if (prevId != null) process.env.KROGER_CLIENT_ID = prevId;
    else delete process.env.KROGER_CLIENT_ID;
    if (prevSecret != null) process.env.KROGER_CLIENT_SECRET = prevSecret;
    else delete process.env.KROGER_CLIENT_SECRET;
  }
});

test("daily mexican-harvest cron is 07:00 UTC and listing photos stay off by default", () => {
  const cron = JSON.parse(
    fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../railway.mexican-harvest.json"), "utf8")
  );
  assert.equal(cron.deploy.cronSchedule, "0 7 * * *");
  const prevSkip = process.env.MEXICAN_HARVEST_SKIP_IMAGES;
  const prevImages = process.env.MEXICAN_HARVEST_LISTING_IMAGES;
  delete process.env.MEXICAN_HARVEST_LISTING_IMAGES;
  delete process.env.MEXICAN_HARVEST_SKIP_IMAGES;
  assert.equal(listingImagePassEnabled(), false);
  process.env.MEXICAN_HARVEST_LISTING_IMAGES = "1";
  process.env.MEXICAN_HARVEST_SKIP_IMAGES = "1";
  assert.equal(listingImagePassEnabled(), false);
  if (prevSkip == null) delete process.env.MEXICAN_HARVEST_SKIP_IMAGES;
  else process.env.MEXICAN_HARVEST_SKIP_IMAGES = prevSkip;
  if (prevImages == null) delete process.env.MEXICAN_HARVEST_LISTING_IMAGES;
  else process.env.MEXICAN_HARVEST_LISTING_IMAGES = prevImages;
});

test("barcode lookup chain records skip reasons when keys are missing", async () => {
  const prevLookup = process.env.BARCODE_LOOKUP_API_KEY;
  const prevEan = process.env.EAN_SEARCH_API_TOKEN;
  delete process.env.BARCODE_LOOKUP_API_KEY;
  delete process.env.EAN_SEARCH_API_TOKEN;
  const result = await lookupBarcodeChain("000000000000", { skip: ["upcitemdb"] });
  assert.equal(result.product, null);
  assert.ok(result.tried.some((row) => row.source === "barcode_lookup" && row.skip === "barcode_lookup_no_key"));
  assert.ok(result.tried.some((row) => row.source === "ean_search" && row.skip === "ean_search_no_token"));
  if (prevLookup) process.env.BARCODE_LOOKUP_API_KEY = prevLookup;
  if (prevEan) process.env.EAN_SEARCH_API_TOKEN = prevEan;
});
