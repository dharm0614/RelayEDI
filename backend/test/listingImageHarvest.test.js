import test from "node:test";
import assert from "node:assert/strict";
import {
  capListingImages,
  capListingImagesBySource,
  confirmIndependentImages,
  ebayListingLooksMexicanBrand,
  extractAmazonProductUrls,
  extractEbayItemUrls,
  extractGalleryImageUrls,
  isGoogleImageHost,
  isUsableListingImageUrl,
  listingImageReading,
  offProductImageUrls,
  offSearchQueries,
  picturesFromMercadoLibreItem,
  scoreListingImageHit,
  shouldWriteListingImage,
} from "../lib/listingImageHarvest.js";
import { rotateRgba90, upscaleRgba } from "../lib/barcodeDecode.js";
import { shouldWriteLive } from "../lib/mexicanRetailHarvest.js";
import {
  confirmWithTextLookup,
  listingImagePassEnabled,
  parseListingVisionJson,
  runListingImagePass,
  shouldRunListingImagePass,
} from "../services/listingImageHarvestService.js";

test("Google Image hosts are never used as listing photos", () => {
  assert.equal(isGoogleImageHost("https://www.google.com/imgres?imgurl=x"), true);
  assert.equal(isGoogleImageHost("https://encrypted-tbn0.gstatic.com/images?q=foo"), true);
  assert.equal(isUsableListingImageUrl("https://www.google.com/images/branding/logo.png"), false);
  assert.equal(isUsableListingImageUrl("https://http2.mlstatic.com/D_NQ_NP_123-MLA.jpg"), true);
  assert.equal(isUsableListingImageUrl("https://m.media-amazon.com/images/G/33/gno/sprites/nav-sprite-global.png"), false);
  assert.equal(isUsableListingImageUrl("https://m.media-amazon.com/images/I/51abc._AC_SX679_.jpg"), true);
});

test("Open Food Facts search falls back from sized query to brand", () => {
  const terms = offSearchQueries("Electrolit mora azul 625ml");
  assert.ok(terms[0].includes("625ml"));
  assert.ok(terms.includes("Electrolit"));
});

test("Amazon galleries keep /dp/ product URLs, not search chrome", () => {
  const html = `<a href="/dp/B0ABC12345">Electrolit</a><img src="https://m.media-amazon.com/images/G/33/gno/sprites/nav-sprite-global.png">`;
  const urls = extractAmazonProductUrls(html, "https://www.amazon.com.mx/s?k=electrolit");
  assert.equal(urls.length, 1);
  assert.match(urls[0], /\/dp\/B0ABC12345/);
});

test("Mercado Libre pictures[] become listing image candidates", () => {
  const pics = picturesFromMercadoLibreItem({
    id: "MLM123",
    title: "Jumex Néctar de Mango 500ml",
    permalink: "https://articulo.mercadolibre.com.mx/MLM123",
    pictures: [{ secure_url: "https://http2.mlstatic.com/pack-back.jpg" }, { url: "https://http2.mlstatic.com/front.jpg" }],
  });
  assert.equal(pics.length, 2);
  assert.match(pics[0].url, /mlstatic/);
  assert.equal(pics[0].listingSource, "mercadolibre");
});

test("retailer galleries copy JSON-LD and og:image URLs and skip Google", () => {
  const html = `
    <meta property="og:image" content="https://i5.walmartimages.com.mx/jumex.jpg">
    <script type="application/ld+json">{"@type":"Product","image":"https://http2.mlstatic.com/ok.jpg"}</script>
    <img src="https://encrypted-tbn0.gstatic.com/images?q=jumex">
  `;
  const urls = extractGalleryImageUrls(html, "https://www.walmart.com.mx/ip/jumex");
  assert.ok(urls.some((url) => /walmartimages/.test(url)));
  assert.ok(urls.every((url) => !/gstatic|google/.test(url)));
});

test("eBay keeps Mexican-brand listings and drops unrelated ones", () => {
  assert.equal(
    ebayListingLooksMexicanBrand({ title: "Jumex Mango 500ml", url: "https://www.ebay.com.mx/itm/1" }, "JUMEX LATA MANGO 16.9oz"),
    true
  );
  assert.equal(
    ebayListingLooksMexicanBrand({ title: "Random Phone Case", location: "Germany", url: "https://www.ebay.com/itm/2" }, "JUMEX LATA MANGO"),
    false
  );
  const html = `<a href="https://www.ebay.com.mx/itm/123"><img alt="Jumex Mango Nectar 500ml"></a>
    <a href="https://www.ebay.com/itm/999"><img alt="iPhone case"></a>`;
  const items = extractEbayItemUrls(html, "https://www.ebay.com.mx/sch/i.html", "Jumex mango 500ml");
  assert.ok(items.some((row) => /123/.test(row.url)));
  assert.ok(items.every((row) => /jumex/i.test(row.title)));
});

test("Open Food Facts image set includes image_url and uploaded ids", () => {
  const urls = offProductImageUrls({
    code: "7501013100990",
    image_url: "https://images.openfoodfacts.org/images/products/750/101/310/0990/front.400.jpg",
    image_packaging_url: "https://images.openfoodfacts.org/images/products/750/101/310/0990/packaging.jpg",
    images: { front_es: { imgid: "1", rev: "3" }, 2: {}, packaging_es: { imgid: "3", rev: "4" } },
  });
  assert.ok(urls.length >= 2);
  assert.ok(urls.every((url) => /openfoodfacts/.test(url)));
  assert.ok(urls.some((url) => /packaging_es\.4\.full\.jpg$/.test(url)));
  assert.ok(urls.some((url) => /front_es\.3\.full\.jpg$/.test(url)));
  assert.ok(urls.every((url) => !/\/1\.full\.jpg$/.test(url)));
});

test("listing image cap is 10 unique URLs", () => {
  const images = Array.from({ length: 15 }, (_, i) => ({ url: `https://http2.mlstatic.com/${i}.jpg` }));
  assert.equal(capListingImages(images).length, 10);
});

test("image cap round-robins listing sources instead of filling from the first", () => {
  const images = [
    ...Array.from({ length: 8 }, (_, i) => ({ url: `https://http2.mlstatic.com/${i}.jpg`, listingSource: "mercadolibre" })),
    { url: "https://images.openfoodfacts.org/a.jpg", listingSource: "open_food_facts" },
    { url: "https://i5.walmartimages.com.mx/b.jpg", listingSource: "retailer_mx:walmart_mx" },
  ];
  const capped = capListingImagesBySource(images, 4);
  assert.equal(capped.length, 4);
  const sources = new Set(capped.map((row) => row.listingSource));
  assert.ok(sources.has("open_food_facts"));
  assert.ok(sources.has("retailer_mx:walmart_mx"));
});

test("two independent listing images confirm a GTIN; one image does not", () => {
  const a = listingImageReading({
    upc: "7501013100990",
    visibleName: "Jumex Mango 500ml",
    visibleSize: "500ml",
    listingTitle: "Jumex Mango",
    listingUrl: "https://articulo.mercadolibre.com.mx/A",
    imageUrl: "https://http2.mlstatic.com/a.jpg",
    method: "decode",
  });
  const b = { ...a, image_url: "https://http2.mlstatic.com/b.jpg", listing_url: "https://world.openfoodfacts.org/product/7501013100990" };
  const two = confirmIndependentImages([a, b]);
  assert.equal(two.confirmed.length, 1);
  assert.equal(two.confirmed[0].confirm_reason, "two_images");
  const one = confirmIndependentImages([a]);
  assert.equal(one.confirmed.length, 0);
  assert.equal(one.unconfirmed.length, 1);
});

test("listing_image needs confirmation to go live", () => {
  const hit = listingImageReading({
    upc: "7501013100990",
    visibleName: "Jumex Mango 500ml",
    listingTitle: "Jumex Mango 500ml",
    listingUrl: "https://example.com/p",
    imageUrl: "https://http2.mlstatic.com/a.jpg",
    method: "decode",
  });
  const low = scoreListingImageHit("JUMEX LATA MANGO 16.9oz", "16.9oz", hit);
  assert.equal(shouldWriteListingImage(low), false);
  assert.equal(shouldWriteLive(low), false);
  const high = scoreListingImageHit("JUMEX LATA MANGO 16.9oz", "16.9oz", { ...hit, confirmed: true, confirm_reason: "two_images" });
  assert.equal(high.confirmed, true);
  assert.equal(shouldWriteLive(high), true);
});

test("pixel rotate and upscale keep dimensions consistent", () => {
  const src = new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255, 10, 11, 12, 255]);
  const rot = rotateRgba90(src, 2, 2);
  assert.equal(rot.width, 2);
  assert.equal(rot.height, 2);
  const up = upscaleRgba(src, 2, 2, 2);
  assert.equal(up.width, 4);
  assert.equal(up.height, 4);
});

test("vision JSON parser copies printed digits and visible name", () => {
  const rows = parseListingVisionJson('{"barcodes":[{"code":"7501013100990","visible_name":"Jumex Mango","visible_size":"500ml"}]}');
  assert.equal(rows[0].code, "7501013100990");
  assert.match(rows[0].visible_name, /Jumex/i);
});

test("image pass is off by default and only for gap products when enabled", () => {
  const prev = process.env.MEXICAN_HARVEST_LISTING_IMAGES;
  delete process.env.MEXICAN_HARVEST_LISTING_IMAGES;
  assert.equal(listingImagePassEnabled(), false);
  assert.equal(shouldRunListingImagePass({ origin: "catalog_gaps", name: "Electrolit mora azul", size: "625ml" }), false);
  process.env.MEXICAN_HARVEST_LISTING_IMAGES = "1";
  assert.equal(listingImagePassEnabled(), true);
  assert.equal(shouldRunListingImagePass({ origin: "catalog_gaps", name: "Electrolit mora azul", size: "625ml" }), true);
  assert.equal(shouldRunListingImagePass({ origin: "seed_brand", name: "Jumex", size: null }), false);
  if (prev == null) delete process.env.MEXICAN_HARVEST_LISTING_IMAGES;
  else process.env.MEXICAN_HARVEST_LISTING_IMAGES = prev;
});

test("mocked listing image pass confirms when two decodes agree", async () => {
  const { hits, log } = await runListingImagePass(
    { name: "JUMEX LATA MANGO 16.9oz", size: "16.9oz", query: "Jumex mango 500ml", origin: "catalog_gaps" },
    {
      images: [
        {
          url: "https://http2.mlstatic.com/a.jpg",
          listingUrl: "https://articulo.mercadolibre.com.mx/A",
          listingTitle: "Jumex Nectar Mango 500ml",
          listingSource: "mercadolibre",
        },
        {
          url: "https://images.openfoodfacts.org/b.jpg",
          listingUrl: "https://world.openfoodfacts.org/product/7501013100990",
          listingTitle: "Jumex Mango 500ml",
          listingSource: "open_food_facts",
        },
      ],
      fetchImage: async () => ({ ok: true, status: 200, buffer: Buffer.from("img") }),
      decodeBarcode: async () => ({
        attempted: 2,
        succeeded: 1,
        codes: [{ upc: "7501013100990", format: "EAN13" }],
      }),
    }
  );
  assert.equal(log.images_fetched, 2);
  assert.ok(log.decodes_succeeded >= 1);
  assert.equal(hits.some((hit) => hit.confirmed && hit.confirm_reason === "two_images"), true);
  assert.equal(log.resolved, true);
});

test("single decode is confirmed by an OFF/catalog text lookup", async () => {
  const hit = listingImageReading({
    upc: "7501013100990",
    visibleName: "Jumex Mango 500ml",
    listingTitle: "Jumex Mango 500ml",
    listingUrl: "https://http2.mlstatic.com/listing",
    imageUrl: "https://http2.mlstatic.com/a.jpg",
    method: "decode",
  });
  const confirmed = await confirmWithTextLookup(hit, { name: "JUMEX LATA MANGO 16.9oz", size: "16.9oz" }, {
    lookupGtin: async () => ({ upc: "7501013100990", item_name: "Jumex Mango Nectar 500ml", brand: "Jumex", size: "500ml", source: "open_food_facts" }),
  });
  assert.equal(confirmed.confirmed, true);
  assert.equal(confirmed.confirm_reason, "open_food_facts");
});

test("single listing image without a text lookup stays unconfirmed for review", async () => {
  const { hits, log } = await runListingImagePass(
    { name: "JUMEX LATA MANGO 16.9oz", size: "16.9oz", query: "Jumex mango 500ml", origin: "catalog_gaps" },
    {
      images: [
        {
          url: "https://http2.mlstatic.com/a.jpg",
          listingUrl: "https://articulo.mercadolibre.com.mx/A",
          listingTitle: "Jumex Nectar Mango 500ml",
          listingSource: "mercadolibre",
        },
      ],
      fetchImage: async () => ({ ok: true, status: 200, buffer: Buffer.from("img") }),
      decodeBarcode: async () => ({
        attempted: 2,
        succeeded: 1,
        codes: [{ upc: "7501013100990", format: "EAN13" }],
      }),
      lookupGtin: async () => null,
    }
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0].confirmed, false);
  assert.equal(log.resolved, false);
  assert.ok(log.rejected.some((row) => row.reason === "unconfirmed_single_image"));
});
