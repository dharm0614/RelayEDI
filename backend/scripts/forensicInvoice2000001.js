/**
 * Forensic unmatched-line report for Mexico Central invoice 2000001 (invoice id 23).
 * Read-only except optional image dump. Does not invent GTINs.
 *
 * Usage:
 *   INVOICE_ID=23 DUMP_IMAGES=/tmp/invoice23 node scripts/forensicInvoice2000001.js
 */
import fs from "fs/promises";
import path from "path";
import dotenv from "dotenv";
dotenv.config();

import { pool, query } from "../lib/db.js";
import { extractSize, normalizeSizeValue, sizesCompatible } from "../services/sizeExtractorService.js";
import { matchInvoiceItems, invalidateProductCache } from "../services/upcMatcher.js";
import { verifyCandidate, catalogSizeOf, searchOpenFoodFacts, searchDuckDuckGo } from "../services/gapWebSearchService.js";
import { isValidGtin, looksLikeBarcode, normalizeGtin } from "../lib/gtin.js";

const INVOICE_ID = Number(process.env.INVOICE_ID || 23);
const DUMP_IMAGES = process.env.DUMP_IMAGES || "";

function brandToken(name) {
  const n = String(name || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const first = n.split(/\s+/).find((tok) => tok.length >= 3 && !/^\d+$/.test(tok));
  if (!first) return n.slice(0, 8);
  if (first === "jarrito") return "jarrito";
  if (first === "penafiel") return "penafiel";
  return first;
}

async function catalogForBrand(name, size) {
  const brand = brandToken(name);
  const like = `%${brand}%`;
  const { rows } = await query(
    `SELECT upc, item_name, brand, size, pack_size, source, weight
     FROM upc_database
     WHERE source IS DISTINCT FROM 'generated'
       AND (
         item_name ILIKE $1 OR brand ILIKE $1 OR COALESCE(name_normalized,'') ILIKE $1
       )
     ORDER BY weight DESC NULLS LAST
     LIMIT 80`,
    [like]
  );
  const printed = size || extractSize(name);
  return rows.map((row) => {
    const catalogSize = normalizeSizeValue(row.size) || extractSize(row.item_name) || extractSize(row.pack_size) || null;
    const compat = printed && catalogSize ? sizesCompatible(printed, catalogSize) : catalogSize ? 0 : 0;
    return {
      upc: row.upc,
      item_name: row.item_name,
      brand: row.brand,
      size: catalogSize,
      pack_size: row.pack_size,
      source: row.source,
      size_compat: printed && catalogSize ? sizesCompatible(printed, catalogSize) : catalogSize ? null : "unknown",
      same_volume: printed && catalogSize ? sizesCompatible(printed, catalogSize) > 0 : false,
      conflicting_size: printed && catalogSize ? sizesCompatible(printed, catalogSize) < 0 : false,
    };
  });
}

async function dumpImages() {
  if (!DUMP_IMAGES) return [];
  await fs.mkdir(DUMP_IMAGES, { recursive: true });
  const { rows } = await query(
    `SELECT id, filename, mime_type, page_number, bytes
     FROM invoice_files WHERE invoice_id = $1 ORDER BY page_number NULLS LAST, id`,
    [INVOICE_ID]
  );
  const out = [];
  for (const row of rows) {
    if (!row.bytes) continue;
    const ext = String(row.mime_type || "").includes("png") ? "png" : "jpg";
    const dest = path.join(DUMP_IMAGES, `page-${row.page_number || row.id}.${ext}`);
    const buf = Buffer.isBuffer(row.bytes) ? row.bytes : Buffer.from(row.bytes);
    await fs.writeFile(dest, buf);
    out.push({ id: row.id, page: row.page_number, path: dest, bytes: buf.length, mime: row.mime_type });
  }
  return out;
}

async function diagnoseItem(item) {
  const printedSize = item.product_size || extractSize(item.item_name);
  const catalog = await catalogForBrand(item.item_name, printedSize);
  const sameVolume = catalog.filter((row) => row.same_volume);
  const conflict = catalog.filter((row) => row.conflicting_size);
  const unknownSize = catalog.filter((row) => row.size_compat === "unknown" || row.size_compat == null);
  invalidateProductCache();
  const matched = await matchInvoiceItems([{ item_name: item.item_name, size: printedSize }], { liveRemote: false });
  const hit = matched[0]?.match || {};
  const gapCands = Array.isArray(item.gap_candidates) ? item.gap_candidates : [];
  const verifiedGaps = [];
  for (const cand of gapCands.slice(0, 8)) {
    const upc = normalizeGtin(cand.upc);
    if (!looksLikeBarcode(upc)) continue;
    const product = (
      await query(
        `SELECT upc, item_name, brand, size, pack_size, description, source FROM upc_database WHERE upc = $1 OR upc = lpad($1,12,'0') OR upc = lpad($1,13,'0') LIMIT 1`,
        [upc]
      )
    ).rows[0] || { upc, item_name: cand.item_name, size: cand.size, source: cand.source };
    const check = verifyCandidate(item.item_name, printedSize, {
      ...product,
      upc,
      item_name: product.item_name || cand.item_name,
      size: product.size || cand.size,
    });
    verifiedGaps.push({ upc, catalog: product.item_name, catalog_size: catalogSizeOf(product), check });
  }

  let root = "unknown";
  let detail = "";
  if (hit.upc) {
    root = "matcher_had_it";
    detail = `Dry-run matcher now assigns ${hit.upc} via ${hit.match_method}. Live row is still blank.`;
  } else if (sameVolume.length) {
    root = "matcher_bug";
    detail = `Catalog has ${sameVolume.length} same-volume row(s) (e.g. ${sameVolume[0].upc} ${sameVolume[0].item_name} ${sameVolume[0].size}) but matcher returned none.`;
  } else if (conflict.length && !sameVolume.length) {
    root = "size_gap";
    detail = `Brand exists, but catalog sizes conflict with printed ${printedSize} (example ${conflict[0].size} ${conflict[0].item_name}). Not the same pack.`;
  } else if (catalog.length && unknownSize.length === catalog.length) {
    root = "catalog_size_unknown";
    detail = `Brand rows exist but none have a usable pack size, so size-aware match refuses.`;
  } else if (!catalog.length) {
    root = "missing_from_catalog";
    detail = `No catalog rows for brand token ${brandToken(item.item_name)}.`;
  } else {
    root = "missing_variant";
    detail = `Brand is in catalog (${catalog.length} rows) but no same-volume flavor/size variant.`;
  }

  return {
    id: item.id,
    item_name: item.item_name,
    printed_size: printedSize,
    sku: item.sku,
    gap_status: item.gap_status,
    live_upc: item.matched_upc || null,
    dry_run_upc: hit.upc || null,
    dry_run_method: hit.match_method || null,
    dry_run_name: hit.matched_name || null,
    dry_run_note: hit.match_note || null,
    dry_run_candidates: hit.candidates || [],
    catalog_count: catalog.length,
    same_volume: sameVolume.slice(0, 8),
    conflicting_sizes: [...new Set(conflict.map((row) => row.size))].slice(0, 8),
    gap_verify: verifiedGaps,
    root,
    detail,
  };
}

const invoice = (await query(`SELECT id, invoice_number, store_id, supplier_name FROM invoices WHERE id = $1`, [INVOICE_ID])).rows[0];
if (!invoice) {
  console.error("Invoice not found", INVOICE_ID);
  process.exit(1);
}
const items = (
  await query(
    `SELECT id, item_name, product_size, sku, matched_upc, match_method, gap_status, gap_candidates
     FROM invoice_items WHERE invoice_id = $1 ORDER BY id`,
    [INVOICE_ID]
  )
).rows;
const unmatched = items.filter((row) => !String(row.matched_upc || "").trim());
const images = await dumpImages();
const reports = [];
for (const item of unmatched) {
  reports.push(await diagnoseItem(item));
}

const counts = {};
for (const row of reports) {
  counts[row.root] = (counts[row.root] || 0) + 1;
}

const out = {
  invoice,
  total: items.length,
  matched: items.length - unmatched.length,
  unmatched: unmatched.length,
  match_rate: items.length ? Number((((items.length - unmatched.length) / items.length) * 100).toFixed(1)) : 0,
  images,
  cause_counts: counts,
  lines: reports,
};
const dest = path.resolve("reports/forensic-2000001.json");
await fs.mkdir(path.dirname(dest), { recursive: true });
await fs.writeFile(dest, JSON.stringify(out, null, 2));
console.log(JSON.stringify({ wrote: dest, ...out, lines: reports.map((row) => ({ id: row.id, name: row.item_name, root: row.root, dry: row.dry_run_upc, detail: row.detail })) }, null, 2));
await pool.end();
