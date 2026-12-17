import test from "node:test";
import assert from "node:assert/strict";
import { gapsToCsv, displayFieldsFromReview } from "../services/gapDashboardService.js";
import { can } from "../middleware/permissions.js";

test("gap export csv includes distributor and counts", () => {
  const csv = gapsToCsv({
    groups: [
      {
        distributor_name: "Mexico Central",
        lines: [
          {
            item_name: "JUMEX LATA MANGO",
            product_size: "16.9oz",
            sku: "277673",
            line_count: 4,
            store_count: 2,
            last_seen: "2026-09-10",
          },
        ],
      },
    ],
  });
  assert.match(csv, /distributor/);
  assert.match(csv, /Mexico Central/);
  assert.match(csv, /277673/);
  assert.match(csv, /4/);
});

test("owners can assign GTINs from the gap dashboard permission set", () => {
  assert.equal(can("owner", "org.update"), true);
  assert.equal(can("store_manager", "org.update"), false);
});

test("review rows expose product name, brand, and size from the producing source", () => {
  const row = displayFieldsFromReview({
    upc: "0748757000224",
    item_name: "0748757000224",
    brand: null,
    size: null,
    source: "openfoodfacts",
    payload: {
      hit: { item_name: "Nachos", brand: "Diana", size: "150g", source: "openfoodfacts" },
    },
  });
  assert.equal(row.item_name, "Nachos");
  assert.equal(row.brand, "Diana");
  assert.equal(row.size, "150g");
  assert.equal(row.conflicting, false);
});

test("Jumex mango candidates stay pending when flagged as a conflict group", () => {
  const row = displayFieldsFromReview({
    upc: "7501020312348",
    item_name: "Jumex Mango Nectar 500ml",
    brand: "Jumex",
    size: "500ml",
    source: "listing_image",
    payload: { conflict_group: "jumex_mango_500ml", hit: { item_name: "Jumex Mango Nectar 500ml", brand: "Jumex", size: "500ml" } },
  });
  assert.equal(row.conflicting, true);
  assert.equal(row.conflict_group, "jumex_mango_500ml");
  assert.equal(row.item_name, "Jumex Mango Nectar 500ml");
});
