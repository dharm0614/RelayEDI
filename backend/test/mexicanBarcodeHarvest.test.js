import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMexicoSearchFeeds,
  collectMexicanBarcodeRows,
  isGs1MexicoGtin,
  mexicanBarcodeWeight,
  offProductToRow,
} from "../lib/mexicanBarcodeHarvest.js";

test("GS1 Mexico prefix 750 is treated as a Mexican GTIN", () => {
  assert.equal(isGs1MexicoGtin("7501013100990"), true);
  assert.equal(isGs1MexicoGtin("049000006346"), false);
  assert.equal(mexicanBarcodeWeight("7501013100990", {}), 16);
  assert.equal(mexicanBarcodeWeight("049000006346", { countries_tags: ["en:mexico"] }), 14);
});

test("OFF Mexico products map to catalog rows without inventing codes", () => {
  const row = offProductToRow({
    code: "7501013100990",
    product_name_en: "Jumex Coconut Pineapple Nectar",
    product_name: "Néctar Coco Piña",
    brands: "Jumex",
    quantity: "500 ml",
    categories: "Beverages,Juices",
    countries_tags: ["en:mexico"],
  });
  assert.equal(row.upc, "7501013100990");
  assert.match(row.item_name, /Jumex|Coconut|Piña|Pina/i);
  assert.equal(row.brand, "Jumex");
  assert.equal(row.weight, 16);
  assert.equal(row.source, "open_food_facts");
  assert.equal(offProductToRow({ code: "2000000000008", product_name: "Internal OFF" }), null);
  assert.equal(offProductToRow({ code: "123", product_name: "Too short" }), null);
});

test("Mexico search feeds cover OFF/OPF/OBF facets plus CPG brands", () => {
  const feeds = buildMexicoSearchFeeds({ pageSize: 100 });
  const facets = feeds.filter((feed) => feed.kind === "facet");
  const brands = feeds.filter((feed) => feed.kind === "brand");
  assert.equal(facets.length, 9);
  assert.ok(brands.some((feed) => feed.brand === "Jumex"));
  assert.ok(brands.some((feed) => feed.brand === "Sabritas"));
  assert.match(facets[0].urlForPage(1), /countries_tags_en=mexico/);
});

test("collector keeps 750 and Mexico-tagged GTINs from mocked Open Food Facts pages", async () => {
  const pages = {
    "https://world.openfoodfacts.org/api/v2/search?countries_tags_en=mexico&page_size=2&page=1&fields=code": {
      count: 2,
      products: [
        {
          code: "7501013100990",
          product_name_en: "Jumex Coconut Pineapple Nectar",
          brands: "Jumex",
          countries_tags: ["en:mexico"],
        },
        {
          code: "7501011154865",
          product_name_en: "Topo Chico Mineral Water",
          brands: "Topo Chico",
          countries_tags: ["en:mexico"],
        },
      ],
    },
  };
  const fetchImpl = async (url) => {
    const body = pages[url] || { count: 0, products: [] };
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  };
  const { rows, stats } = await collectMexicanBarcodeRows({
    fetchImpl,
    delayMs: 0,
    feeds: [
      {
        source: "open_food_facts",
        pageSize: 2,
        maxPages: 3,
        urlForPage: (page) =>
          `https://world.openfoodfacts.org/api/v2/search?countries_tags_en=mexico&page_size=2&page=${page}&fields=code`,
      },
    ],
  });
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => isGs1MexicoGtin(row.upc)));
  assert.equal(stats.pages, 1);
  assert.equal(stats.seen, 2);
});
