/**
 * Background gap-filler: rank unmatched product+size lines, then try
 * image re-extract, web search, and manufacturer catalog requests.
 * Never overwrites an existing matched_upc.
 */
import { query } from "../lib/db.js";
import { extractSize } from "./sizeExtractorService.js";
import { invalidateProductCache, matchInvoiceItems } from "./upcMatcher.js";
import {
  catalogProductByUpc,
  enrichGtin,
  gapKey,
  isSectionHeader,
  persistAcceptedProduct,
  productKey,
  productWithPrintedSize,
  searchAndResolveGap,
  sizeKey,
  verifyCandidate,
} from "./gapWebSearchService.js";
import { extractBarcodesFromInvoice, matchExtractedBarcodes } from "./gapBarcodeExtractService.js";
import { requestCatalogsForUnmatched } from "./supplierCatalogRequestService.js";
import { enqueueJob } from "./cacheService.js";
import { isInvoiceExtractBusy } from "./claudeVision.js";
import { isValidGtin, normalizeGtin } from "../lib/gtin.js";

export async function applyUpcToUnmatchedItem(item, { upc, method, note, product, candidates = [] }) {
  if (!item?.id || !upc) return false;
  const { rowCount } = await query(
    `UPDATE invoice_items
     SET matched_upc = $1,
         match_score = $2,
         match_method = $3,
         match_note = $4,
         brand = COALESCE($5, brand),
         category = COALESCE($6, category),
         match_candidates = $7::jsonb,
         gap_status = 'resolved',
         gap_candidates = '[]'::jsonb
     WHERE id = $8
       AND (matched_upc IS NULL OR btrim(matched_upc) = '')`,
    [
      upc,
      product?.confidence || 0.92,
      method,
      note || null,
      product?.brand || null,
      product?.category || null,
      JSON.stringify(candidates),
      item.id,
    ]
  );
  return rowCount > 0;
}

export async function rematchUnmatchedWithUpc(upc, { note, method } = {}) {
  if (!upc) return 0;
  invalidateProductCache();
  const unmatched = (
    await query(
      `SELECT ii.id, ii.item_name, ii.product_size, ii.sku, i.supplier_name, i.supplier
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       WHERE ii.matched_upc IS NULL OR btrim(ii.matched_upc) = ''
       ORDER BY ii.id DESC
       LIMIT 800`
    )
  ).rows;
  let applied = 0;
  const { distributorIdsForSupplierName } = await import("./distributorItemAliasService.js");
  for (const item of unmatched) {
    const distributorIds = await distributorIdsForSupplierName(item.supplier_name || item.supplier);
    const hit = (
      await matchInvoiceItems(
        [{ item_name: item.item_name, size: item.product_size, sku: item.sku }],
        { liveRemote: false, distributorIds: distributorIds.length ? distributorIds : undefined }
      )
    )[0]?.match;
    if (!hit?.upc || String(hit.upc) !== String(upc)) continue;
    const ok = await applyUpcToUnmatchedItem(item, {
      upc: hit.upc,
      method: method || hit.match_method || "web_search",
      note: note || hit.match_note || null,
      product: hit,
      candidates: hit.candidates || [],
    });
    if (ok) applied += 1;
  }
  return applied;
}

export async function upsertGap({ itemName, size, brand, status = "open" }) {
  const key = gapKey(itemName, size);
  const sizeText = sizeKey(itemName, size) || size || extractSize(itemName) || null;
  const row = (
    await query(
      `INSERT INTO catalog_gaps (gap_key, product_name, size_text, brand, frequency, status, last_attempt_at, updated_at)
       VALUES ($1,$2,$3,$4,1,$5, NOW(), NOW())
       ON CONFLICT (gap_key) DO UPDATE SET
         frequency = catalog_gaps.frequency + 1,
         product_name = EXCLUDED.product_name,
         size_text = COALESCE(EXCLUDED.size_text, catalog_gaps.size_text),
         brand = COALESCE(EXCLUDED.brand, catalog_gaps.brand),
         status = CASE WHEN catalog_gaps.status = 'resolved' THEN catalog_gaps.status ELSE EXCLUDED.status END,
         last_attempt_at = NOW(),
         updated_at = NOW()
       RETURNING *`,
      [key, itemName, sizeText, brand || null, status]
    )
  ).rows[0];
  return row;
}

export async function markGapResolved(gap, upc, via) {
  if (!gap?.id || !upc) return;
  await query(
    `UPDATE catalog_gaps
     SET status = 'resolved', resolved_upc = $2, resolved_via = $3, updated_at = NOW()
     WHERE id = $1`,
    [gap.id, upc, via]
  );
}

export async function setItemGap(itemId, status, candidates = []) {
  await query(
    `UPDATE invoice_items
     SET gap_status = $2, gap_candidates = $3::jsonb
     WHERE id = $1 AND (matched_upc IS NULL OR btrim(matched_upc) = '')`,
    [itemId, status, JSON.stringify(candidates || [])]
  );
}

export async function indexUnmatchedItems(items) {
  const indexed = [];
  for (const item of items || []) {
    if (String(item.matched_upc || "").trim()) continue;
    const size = item.product_size || extractSize(item.item_name);
    if (isSectionHeader(item.item_name, size)) {
      await setItemGap(item.id, "skipped_header", []);
      continue;
    }
    const gap = await upsertGap({
      itemName: item.item_name,
      size,
      status: "searching",
    });
    indexed.push({ item, gap, size, key: gap.gap_key, frequency: gap.frequency });
  }
  indexed.sort((a, b) => b.frequency - a.frequency);
  return indexed;
}

export async function aggregateUnmatchedGaps() {
  const unmatched = (
    await query(
      `SELECT ii.id, ii.item_name, ii.product_size, ii.matched_upc
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       WHERE (ii.matched_upc IS NULL OR btrim(ii.matched_upc) = '')
       ORDER BY ii.id DESC
       LIMIT 2000`
    )
  ).rows;
  return indexUnmatchedItems(unmatched);
}

async function applySearchHit(indexed, accepted, candidates, via) {
  let resolved = 0;
  for (const row of indexed) {
    if (accepted?.upc) {
      const printedSize = row.size || extractSize(row.item.item_name);
      const stamped = productWithPrintedSize(accepted, printedSize);
      const check = verifyCandidate(row.item.item_name, printedSize, stamped);
      if (!check.ok) {
        await setItemGap(row.item.id, candidates.length ? "search_found" : "pending_resolution", candidates);
        continue;
      }
      const stored = await persistAcceptedProduct(check.product || stamped, row.item.item_name, via);
      const ok = await applyUpcToUnmatchedItem(row.item, {
        upc: stored.upc,
        method: via,
        note: via === "web_search" ? "Found via online barcode search." : "Found from the printed barcode on the invoice.",
        product: stored,
      });
      if (ok) {
        await markGapResolved(row.gap, stored.upc, via);
        resolved += 1;
        continue;
      }
    }
    await setItemGap(row.item.id, candidates.length ? "search_found" : "pending_resolution", candidates);
    if (row.gap?.id && candidates.length) {
      await query(`UPDATE catalog_gaps SET status = 'pending_scan', updated_at = NOW() WHERE id = $1 AND status <> 'resolved'`, [
        row.gap.id,
      ]).catch(() => {});
    }
  }
  return resolved;
}

export async function applyVerifiedGapCandidates(items = []) {
  let resolved = 0;
  for (const item of items || []) {
    if (String(item.matched_upc || "").trim()) continue;
    if (isSectionHeader(item.item_name, item.product_size || extractSize(item.item_name))) continue;
    const cands = Array.isArray(item.gap_candidates) ? item.gap_candidates : [];
    const verified = cands.find((row) => row?.verified && row?.upc && isValidGtin(normalizeGtin(row.upc)));
    if (!verified) continue;
    const upc = normalizeGtin(verified.upc);
    let product = (await catalogProductByUpc(upc)) || (await enrichGtin(upc));
    if (!product) {
      product = {
        upc,
        item_name: verified.item_name || item.item_name,
        size: verified.size || item.product_size,
        source: verified.source || "web_search",
        weight: 18,
      };
    }
    const printedSize = item.product_size || extractSize(item.item_name);
    const stamped = productWithPrintedSize(product, printedSize);
    const check = verifyCandidate(item.item_name, printedSize, stamped);
    if (!check.ok) continue;
    const stored = await persistAcceptedProduct(check.product || stamped, item.item_name, verified.source || "web_search");
    const ok = await applyUpcToUnmatchedItem(item, {
      upc: stored.upc,
      method: "web_search",
      note: "Found via online barcode search.",
      product: stored,
    });
    if (ok) resolved += 1;
  }
  if (resolved) invalidateProductCache();
  return resolved;
}

export async function fillGapsForInvoice(invoiceId, { forceVision = false } = {}) {
  const invoice = (await query(`SELECT * FROM invoices WHERE id = $1`, [invoiceId])).rows[0];
  if (!invoice) return { error: "Invoice not found." };

  const items = (await query(`SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id`, [invoiceId])).rows;
  const before = items.filter((item) => String(item.matched_upc || "").trim()).length;
  const unmatched = items.filter((item) => !String(item.matched_upc || "").trim());

  const report = {
    invoice_id: Number(invoiceId),
    total: items.length,
    matched_before: before,
    resolved_web_search: 0,
    resolved_image_extract: 0,
    catalog_requests: [],
    pending_scan: 0,
    skipped_header: 0,
    unmatched_after: unmatched.length,
    match_rate_before: items.length ? before / items.length : 0,
    vision_skipped_busy: false,
    searches_capped: false,
  };

  for (const item of unmatched) {
    if (isSectionHeader(item.item_name, item.product_size || extractSize(item.item_name))) {
      await setItemGap(item.id, "skipped_header", []);
      report.skipped_header += 1;
    } else if (!item.gap_status) {
      await setItemGap(item.id, "pending_resolution", []);
    }
  }

  report.resolved_web_search += await applyVerifiedGapCandidates(unmatched);

  const stillUnmatched = (
    await query(
      `SELECT * FROM invoice_items WHERE invoice_id = $1 AND (matched_upc IS NULL OR btrim(matched_upc) = '') ORDER BY id`,
      [invoiceId]
    )
  ).rows;

  const visionBusy = isInvoiceExtractBusy();
  const barcodes = await extractBarcodesFromInvoice(invoiceId, { force: forceVision, ignoreBusy: forceVision });
  report.vision_skipped_busy = Boolean(barcodes.skippedBusy) || (visionBusy && !barcodes.length && !forceVision);
  const assignments = await matchExtractedBarcodes({ items: stillUnmatched, barcodes });
  for (const hit of assignments) {
    const ok = await applyUpcToUnmatchedItem(hit.item, {
      upc: hit.upc,
      method: "image_extract",
      note: "Found from the printed barcode on the invoice.",
      product: hit.product,
    });
    if (ok) report.resolved_image_extract += 1;
  }
  if (report.resolved_image_extract) {
    invalidateProductCache();
  }

  const fresh = (await query(`SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id`, [invoiceId])).rows;
  const stillOpen = fresh.filter((item) => !String(item.matched_upc || "").trim());
  const indexed = await indexUnmatchedItems(stillOpen);

  const byKey = new Map();
  for (const row of indexed) {
    const list = byKey.get(row.key) || [];
    list.push(row);
    byKey.set(row.key, list);
  }
  const rankedKeys = [...byKey.entries()].sort((a, b) => (b[1][0]?.frequency || 0) - (a[1][0]?.frequency || 0));
  const MAX_WEB_SEARCHES = Math.max(1, Number(process.env.GAP_WEB_SEARCHES_PER_RUN || 30));
  const searchedIds = new Set();
  let searches = 0;

  for (const [, group] of rankedKeys) {
    const sample = group[0];
    if (isSectionHeader(sample.item.item_name, sample.size)) continue;
    const alreadyTried = group.every((row) =>
      ["search_found", "pending_scan", "catalog_requested"].includes(row.item.gap_status)
    );
    if (alreadyTried) continue;
    if (searches >= MAX_WEB_SEARCHES) {
      report.searches_capped = true;
      break;
    }
    searches += 1;
    for (const row of group) searchedIds.add(row.item.id);
    const result = await searchAndResolveGap({
      itemName: sample.item.item_name,
      size: sample.size,
      gapId: sample.gap?.id,
    });
    if (result.accepted?.upc) {
      invalidateProductCache();
      const applied = await applySearchHit(group, result.accepted, result.candidates, "web_search");
      report.resolved_web_search += applied;
      const extra = await rematchUnmatchedWithUpc(result.accepted.upc, {
        method: "web_search",
        note: "Found via online barcode search.",
      });
      report.resolved_web_search += Math.max(0, extra - applied);
    } else {
      await applySearchHit(group, null, result.candidates || [], "web_search");
    }
  }

  const remaining = (
    await query(
      `SELECT * FROM invoice_items WHERE invoice_id = $1 AND (matched_upc IS NULL OR btrim(matched_upc) = '') ORDER BY id`,
      [invoiceId]
    )
  ).rows.filter((item) => item.gap_status !== "skipped_header");

  report.catalog_requests = await requestCatalogsForUnmatched(remaining);

  for (const item of remaining) {
    const still = (await query(`SELECT matched_upc, gap_status, gap_candidates FROM invoice_items WHERE id = $1`, [item.id]))
      .rows[0];
    if (String(still?.matched_upc || "").trim()) continue;
    if (report.searches_capped && !searchedIds.has(item.id)) {
      if (!still?.gap_status) await setItemGap(item.id, "pending_resolution", still?.gap_candidates || []);
      continue;
    }
    const brandRequested = report.catalog_requests.some((row) =>
      String(item.item_name || "")
        .toLowerCase()
        .includes(String(row.brand || "").toLowerCase().split(" ")[0])
    );
    const status = still?.gap_status === "search_found" ? "search_found" : brandRequested ? "catalog_requested" : "pending_scan";
    await setItemGap(item.id, status, still?.gap_candidates || []);
    if (status === "pending_scan" || status === "catalog_requested" || status === "search_found") {
      report.pending_scan += 1;
    }
    const key = gapKey(item.item_name, item.product_size);
    await query(
      `UPDATE catalog_gaps SET status = $2, updated_at = NOW() WHERE gap_key = $1 AND status <> 'resolved'`,
      [key, status === "search_found" ? "pending_scan" : status]
    ).catch(() => {});
  }

  const afterItems = (await query(`SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id`, [invoiceId])).rows;
  const after = afterItems.filter((item) => String(item.matched_upc || "").trim()).length;
  report.matched_after = after;
  report.unmatched_after = afterItems.length - after;
  report.match_rate_after = afterItems.length ? after / afterItems.length : 0;
  report.extracted_barcodes = barcodes.length;
  if ((report.vision_skipped_busy && report.unmatched_after > 0) || report.searches_capped) {
    enqueueJob({ type: "gap_fill", invoice_id: invoiceId }).catch(() => {});
  }
  return report;
}

export async function fillAllOpenGaps({ limit = 40 } = {}) {
  await aggregateUnmatchedGaps();
  const gaps = (
    await query(
      `SELECT * FROM catalog_gaps
       WHERE status IN ('open','searching','pending_scan','catalog_requested')
       ORDER BY frequency DESC, id ASC
       LIMIT $1`,
      [limit]
    )
  ).rows;
  let resolved = 0;
  for (const gap of gaps) {
    const result = await searchAndResolveGap({
      itemName: gap.product_name,
      size: gap.size_text,
      gapId: gap.id,
    });
    if (!result.accepted?.upc) continue;
    invalidateProductCache();
    const applied = await rematchUnmatchedWithUpc(result.accepted.upc, {
      method: "web_search",
      note: "Found via online barcode search.",
    });
    await markGapResolved(gap, result.accepted.upc, "web_search");
    resolved += applied;
  }
  return { resolved, searched: gaps.length };
}

export { productKey, sizeKey, gapKey };
