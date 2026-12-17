/**
 * Production review-queue curation:
 * - Reject 5507424577064 (550 is not a GS1 prefix)
 * - Flag both Jumex 500ml mango candidates as conflicting (do not accept)
 * - Seed Open Food Facts name/brand/size for listing-photo GTINs that were numbers only
 *
 * Does not auto-accept anything.
 */
import dotenv from "dotenv";
dotenv.config();

import { query, pool } from "../lib/db.js";
import {
  flagReviewConflictGroup,
  reviewGtin,
  upsertPendingGtinReview,
} from "../services/gapDashboardService.js";

const INVALID_GS1 = "5507424577064";
const JUMEX_MANGO = ["7501020312348", "7501013100990"];
const OFF_PHOTOS = [
  { upc: "0748757000224", itemName: "Nachos", brand: "Diana", size: "150g" },
  { upc: "0748757001634", itemName: "Palitos chilimon", brand: "Diana", size: "169g" },
  { upc: "0748757007353", itemName: "Palitos ChiLimón", brand: "Diana", size: null },
  { upc: "7501011111028", itemName: "Rancheritos", brand: "Sabritas", size: "60 g" },
  { upc: "7501056900168", itemName: "Bubbaloo extrem", brand: "Adams", size: "16.6g" },
  { upc: "7501073842847", itemName: "Peñafiel Mangada", brand: "Peñafiel", size: "2 l" },
  { upc: "7501441611112", itemName: "Toronjita", brand: "Jarritos", size: "2 l" },
  { upc: "7503006897597", itemName: "Jarritos", brand: "Jarritos", size: null },
];

async function main() {
  const invalid = (
    await query(
      `SELECT id, upc, status FROM mexican_gtin_review WHERE upc = $1 ORDER BY id`,
      [INVALID_GS1]
    )
  ).rows;
  const rejected = [];
  for (const row of invalid) {
    if (row.status === "rejected") continue;
    rejected.push(
      await reviewGtin(row.id, {
        status: "rejected",
        reviewerNote: "invalid_gs1_prefix_550",
      })
    );
  }

  const flagged = await flagReviewConflictGroup({
    upcs: JUMEX_MANGO,
    group: "jumex_mango_500ml",
    note: "Two GTINs for Jumex mango 500ml. Leave both pending; do not auto-accept.",
  });

  const seeded = [];
  await query(
    `DELETE FROM mexican_gtin_review
     WHERE source = 'openfoodfacts'
       AND upc IN ('748757000224','748757001634','748757007353')`
  );
  for (const row of OFF_PHOTOS) {
    const saved = await upsertPendingGtinReview({
      upc: row.upc,
      itemName: row.itemName,
      brand: row.brand,
      size: row.size,
      source: "openfoodfacts",
      queryName: row.itemName,
      payload: {
        hit: {
          upc: row.upc,
          item_name: row.itemName,
          brand: row.brand,
          size: row.size,
          source: "openfoodfacts",
        },
        scored: { reason: "off_listing_photo", confidence: 0.4 },
      },
    });
    if (saved) seeded.push(saved);
  }

  const queue = (
    await query(
      `SELECT upc, item_name, brand, size, source, status, payload->>'conflict_group' AS conflict_group, reject_reason
       FROM mexican_gtin_review
       WHERE upc = ANY($1)
          OR source = 'openfoodfacts'
       ORDER BY upc, source`,
      [[INVALID_GS1, ...JUMEX_MANGO, ...OFF_PHOTOS.map((row) => row.upc)]]
    )
  ).rows;

  console.log(
    JSON.stringify(
      {
        rejected: rejected.map((row) => ({ id: row.id, upc: row.upc, status: row.status, reject_reason: row.reject_reason })),
        flagged: flagged.map((row) => ({
          id: row.id,
          upc: row.upc,
          status: row.status,
          conflict_group: row.conflict_group,
          item_name: row.item_name,
          brand: row.brand,
          size: row.size,
        })),
        seeded: seeded.map((row) => ({
          id: row.id,
          upc: row.upc,
          item_name: row.item_name,
          brand: row.brand,
          size: row.size,
          status: row.status,
        })),
        queue,
      },
      null,
      2
    )
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end().catch(() => {}));
