/**
 * Automated manufacturer catalog requests for unmatched major brands.
 * Persists every attempt. Does not invent GTINs.
 */
import { query } from "../lib/db.js";
import { sendSupplierCatalogRequest, emailProviderReady } from "./emailService.js";
import { detectedBrand } from "./gapWebSearchService.js";

export const MAJOR_BRANDS = [
  {
    brand: "Jumex",
    detect: ["jumex"],
    to: "catalog@example.com",
  },
  {
    brand: "Jarritos",
    detect: ["jarrito", "jarritos"],
    to: null,
    skip: "No public catalog email; contact form only.",
  },
  {
    brand: "Coca-Cola",
    detect: ["coca cola", "coca-cola", "coke"],
    to: null,
    skip: "No public convenience-catalog email listed.",
  },
  {
    brand: "PepsiCo",
    detect: ["pepsi", "pepsico", "amp 365", "amp365"],
    to: null,
    skip: "No public convenience-catalog email listed.",
  },
  {
    brand: "Aloevine",
    detect: ["aloevine", "aloe vine"],
    to: null,
    skip: "No public trade email found.",
  },
  {
    brand: "Peñafiel",
    detect: ["penafiel", "peñafiel"],
    to: null,
    skip: "No public convenience-catalog email listed.",
  },
  {
    brand: "Sabritas",
    detect: ["sabrita", "sabritas", "churrumaiz", "churrumais", "rancherito"],
    to: null,
    skip: "PepsiCo brand; no public convenience-catalog email listed.",
  },
  {
    brand: "Diana",
    detect: ["diana"],
    to: null,
    skip: "No public convenience-catalog email listed.",
  },
  {
    brand: "Adams",
    detect: ["adams", "bubbaloo"],
    to: null,
    skip: "Mondelez brand; no public convenience-catalog email listed.",
  },
];

const COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

export function brandForUnmatchedName(name) {
  const detected = detectedBrand(name);
  if (!detected) return null;
  return (
    MAJOR_BRANDS.find((row) => row.detect.some((token) => detected === token || detected.includes(token) || token.includes(detected))) ||
    MAJOR_BRANDS.find((row) => row.detect.some((token) => String(name || "").toLowerCase().includes(token))) ||
    null
  );
}

export async function requestCatalogForBrand(brandRow, examples = []) {
  if (!brandRow?.brand) return null;
  const existing = (
    await query(`SELECT * FROM supplier_catalog_requests WHERE lower(brand) = lower($1) ORDER BY id DESC LIMIT 1`, [
      brandRow.brand,
    ])
  ).rows[0];
  if (existing && Date.now() - new Date(existing.last_requested_at).getTime() < COOLDOWN_MS) {
    return { ...existing, skipped: "cooldown" };
  }

  let status = "draft";
  if (brandRow.to && emailProviderReady()) {
    try {
      const sent = await sendSupplierCatalogRequest({
        to: brandRow.to,
        brand: brandRow.brand,
        replyTo: process.env.CATALOG_REQUEST_REPLY_TO || null,
      });
      status = sent?.demo ? "demo" : "sent";
    } catch {
      status = "failed";
    }
  } else if (!brandRow.to) {
    status = "draft";
  } else {
    status = "demo";
  }

  if (existing) {
    return (
      await query(
        `UPDATE supplier_catalog_requests
         SET to_email = COALESCE($2, to_email), status = $3, examples = $4::jsonb, last_requested_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [existing.id, brandRow.to || null, status, JSON.stringify(examples.slice(0, 8))]
      )
    ).rows[0];
  }

  return (
    await query(
      `INSERT INTO supplier_catalog_requests (brand, to_email, status, examples, last_requested_at)
       VALUES ($1,$2,$3,$4::jsonb, NOW())
       RETURNING *`,
      [brandRow.brand, brandRow.to || null, status, JSON.stringify(examples.slice(0, 8))]
    )
  ).rows[0];
}

export async function requestCatalogsForUnmatched(items) {
  const byBrand = new Map();
  for (const item of items || []) {
    const brand = brandForUnmatchedName(item.item_name || item.product_name);
    if (!brand) continue;
    const list = byBrand.get(brand.brand) || { brand, examples: [] };
    list.examples.push({
      item_name: item.item_name,
      size: item.product_size || null,
    });
    byBrand.set(brand.brand, list);
  }
  const requested = [];
  for (const { brand, examples } of byBrand.values()) {
    const row = await requestCatalogForBrand(brand, examples);
    if (row) requested.push({ brand: brand.brand, status: row.status, skipped: row.skipped || null });
  }
  return requested;
}
