/**
 * Admin gap dashboard: unmatched invoice lines grouped by distributor,
 * one-click GTIN assign, export, and harvest/import review queues.
 */
import { query } from "../lib/db.js";
import { isValidGtin, looksLikeBarcode, normalizeGtin } from "../lib/gtin.js";
import { upsertCatalogProduct, rememberNameAlias } from "./goUpcService.js";
import { rematchUnmatchedWithUpc } from "./gapFillerService.js";
import { rememberDistributorItemAlias, listCatalogConflicts, resolveCatalogConflict } from "./distributorItemAliasService.js";
import { AppError } from "../utils/errors.js";
import { persistAcceptedProduct } from "./gapWebSearchService.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";

function firstDisplayText(...values) {
  const fallback = [];
  for (const value of values) {
    const text = value == null ? "" : String(value).trim();
    if (!text) continue;
    if (/^\d{8,14}$/.test(text) || text.toLowerCase() === "unknown") {
      fallback.push(text);
      continue;
    }
    return text;
  }
  return fallback[0] || null;
}

export function displayFieldsFromReview(row = {}) {
  const payload = row.payload && typeof row.payload === "object" && !Array.isArray(row.payload) ? row.payload : {};
  const hit = payload.hit && typeof payload.hit === "object" && !Array.isArray(payload.hit) ? payload.hit : {};
  return {
    item_name: firstDisplayText(row.item_name, hit.item_name, hit.product_name, row.query_name) || row.item_name || "",
    brand: firstDisplayText(row.brand, hit.brand),
    size: firstDisplayText(row.size, hit.size, hit.pack_size),
    conflict_group: payload.conflict_group || null,
    conflicting: Boolean(payload.conflict_group),
  };
}

export function enrichGtinReviewRow(row) {
  return { ...row, ...displayFieldsFromReview(row) };
}

export async function unmatchedGapReport({ days = 7, limit = 80 } = {}) {
  const windowDays = Math.min(Math.max(Number(days) || 7, 1), 90);
  const { rows } = await query(
    `SELECT COALESCE(i.supplier_name, i.supplier, 'Unknown') AS distributor_name,
            ii.item_name,
            ii.product_size,
            ii.sku,
            COUNT(*)::int AS line_count,
            COUNT(DISTINCT i.store_id)::int AS store_count,
            MIN(ii.id)::int AS sample_item_id,
            MAX(i.created_at) AS last_seen
     FROM invoice_items ii
     JOIN invoices i ON i.id = ii.invoice_id
     WHERE (ii.matched_upc IS NULL OR btrim(ii.matched_upc) = '')
       AND COALESCE(ii.item_name, '') <> ''
       AND i.created_at >= NOW() - ($1::text || ' days')::interval
     GROUP BY 1, 2, 3, 4
     ORDER BY COUNT(*) DESC, MAX(i.created_at) DESC
     LIMIT $2`,
    [String(windowDays), Math.min(Number(limit) || 80, 300)]
  );
  const grouped = new Map();
  for (const row of rows) {
    const key = row.distributor_name;
    if (!grouped.has(key)) grouped.set(key, { distributor_name: key, unmatched: 0, lines: [] });
    const bucket = grouped.get(key);
    bucket.unmatched += row.line_count;
    bucket.lines.push(row);
  }
  return {
    days: windowDays,
    groups: [...grouped.values()],
    total_lines: rows.reduce((sum, row) => sum + Number(row.line_count || 0), 0),
  };
}

export function gapsToCsv(report) {
  const header = ["distributor", "item_name", "size", "sku", "line_count", "store_count", "last_seen"];
  const lines = [header.join(",")];
  for (const group of report.groups || []) {
    for (const row of group.lines || []) {
      lines.push(
        [group.distributor_name, row.item_name, row.product_size, row.sku, row.line_count, row.store_count, row.last_seen]
          .map((cell) => `"${String(cell ?? "").replace(/"/g, '""')}"`)
          .join(",")
      );
    }
  }
  return lines.join("\n");
}

export async function assignGapGtin({
  itemName,
  size = null,
  sku = null,
  gtin,
  distributorName = null,
  distributorId = null,
} = {}) {
  const code = normalizeGtin(gtin);
  if (!looksLikeBarcode(code) || !isValidGtin(code)) {
    throw new AppError("Enter a valid GTIN with a correct check digit.", 400);
  }
  const name = String(itemName || "").trim();
  if (!name) throw new AppError("item_name is required.", 400);
  const product = await upsertCatalogProduct({
    upc: code,
    item_name: name,
    brand: name.split(/\s+/)[0],
    pack_size: size,
    size,
    category: "Grocery",
    source: "user_correction",
    weight: 80,
    name_normalized: normalizeName(name),
  });
  await rememberNameAlias(name, code, "admin_assign");
  let distId = distributorId;
  if (!distId && distributorName) {
    const { resolveDistributor, ensureDistributor } = await import("./distributorCatalogService.js");
    try {
      distId = (await resolveDistributor(distributorName)).id;
    } catch {
      distId = (await ensureDistributor({ name: distributorName })).id;
    }
  }
  if (distId && sku) {
    await rememberDistributorItemAlias({
      distributorId: distId,
      itemNumber: sku,
      gtin: code,
      productName: name,
      packSize: size,
      source: "admin_assign",
    });
  }
  const rematched = await rematchUnmatchedWithUpc(code, {
    method: "admin_assign",
    note: "Assigned from the gap dashboard.",
  });
  return { product, rematched };
}

export async function listGtinReview({ status = "pending", limit = 80 } = {}) {
  const { rows } = await query(
    `SELECT * FROM mexican_gtin_review
     WHERE ($1::text IS NULL OR status = $1)
     ORDER BY created_at DESC
     LIMIT $2`,
    [status || null, Math.min(Number(limit) || 80, 300)]
  );
  const missing = rows.filter((row) => {
    const fields = displayFieldsFromReview(row);
    return !fields.brand || !fields.size || !fields.item_name;
  });
  let logsByUpc = {};
  if (missing.length) {
    try {
      const { rows: logs } = await query(
        `SELECT DISTINCT ON (upc) upc, item_name, brand, size, source, payload
         FROM harvest_decode_log
         WHERE upc = ANY($1)
         ORDER BY upc, created_at DESC`,
        [missing.map((row) => row.upc)]
      );
      logsByUpc = Object.fromEntries(logs.map((row) => [row.upc, row]));
    } catch {
      logsByUpc = {};
    }
  }
  return rows.map((row) => {
    const log = logsByUpc[row.upc];
    return enrichGtinReviewRow({
      ...row,
      item_name: row.item_name || log?.item_name,
      brand: row.brand || log?.brand,
      size: row.size || log?.size,
    });
  });
}

export async function listHarvestDecodes({ limit = 20 } = {}) {
  try {
    const { rows } = await query(
      `SELECT * FROM harvest_decode_log ORDER BY created_at DESC LIMIT $1`,
      [Math.min(Number(limit) || 20, 100)]
    );
    return rows.map((row) => enrichGtinReviewRow(row));
  } catch {
    return [];
  }
}

export async function flagReviewConflictGroup({ upcs, group, note = "conflicting_candidate" } = {}) {
  const codes = [...new Set((upcs || []).map((upc) => String(upc || "").replace(/\D/g, "")).filter(Boolean))];
  const label = String(group || "").trim();
  if (!codes.length || !label) throw new AppError("upcs and group are required.", 400);
  const { rows } = await query(
    `UPDATE mexican_gtin_review
     SET payload = COALESCE(payload, '{}'::jsonb)
       || jsonb_build_object('conflict_group', $2::text, 'conflict_note', $3::text)
     WHERE upc = ANY($1::text[])
       AND status = 'pending'
     RETURNING *`,
    [codes, label, note]
  );
  return rows.map(enrichGtinReviewRow);
}

export async function upsertPendingGtinReview({
  upc,
  itemName,
  brand = null,
  size = null,
  source,
  queryName,
  payload = {},
} = {}) {
  const raw = String(upc || "").replace(/\D/g, "");
  const code = isValidGtin(raw) ? raw : normalizeGtin(upc);
  if (!looksLikeBarcode(code) || !isValidGtin(code)) {
    throw new AppError("Enter a valid GTIN with a correct check digit.", 400);
  }
  const name = String(itemName || queryName || "").trim();
  if (!name) throw new AppError("item_name is required.", 400);
  const src = String(source || "unknown").trim() || "unknown";
  const queryLabel = String(queryName || name).trim();
  const { rows } = await query(
    `INSERT INTO mexican_gtin_review (upc, item_name, brand, size, source, query_name, confidence, payload, status)
     VALUES ($1,$2,$3,$4,$5,$6,0.4,$7::jsonb,'pending')
     ON CONFLICT (upc, source, query_name) DO UPDATE SET
       item_name = COALESCE(NULLIF(EXCLUDED.item_name, ''), mexican_gtin_review.item_name),
       brand = COALESCE(EXCLUDED.brand, mexican_gtin_review.brand),
       size = COALESCE(EXCLUDED.size, mexican_gtin_review.size),
       payload = COALESCE(mexican_gtin_review.payload, '{}'::jsonb) || EXCLUDED.payload
     WHERE mexican_gtin_review.status = 'pending'
     RETURNING *`,
    [code, name, brand || null, size || null, src, queryLabel, JSON.stringify(payload)]
  );
  return rows[0] ? enrichGtinReviewRow(rows[0]) : null;
}

export async function reviewGtin(id, { status, reviewerNote = null } = {}) {
  const next = status === "accepted" ? "accepted" : "rejected";
  const row = (
    await query(
      `UPDATE mexican_gtin_review
       SET status = $2, reject_reason = COALESCE($3, reject_reason)
       WHERE id = $1
       RETURNING *`,
      [id, next, reviewerNote]
    )
  ).rows[0];
  if (!row) throw new AppError("Review row not found.", 404);
  if (next === "accepted" && isValidGtin(row.upc)) {
    await persistAcceptedProduct(
      {
        upc: row.upc,
        item_name: row.item_name,
        brand: row.brand,
        pack_size: row.size,
        size: row.size,
        source: "harvest_review",
      },
      row.query_name || row.item_name,
      "harvest_review"
    );
    await rematchUnmatchedWithUpc(row.upc, {
      method: "harvest_review",
      note: "Accepted from the harvest review queue.",
    });
  }
  return row;
}

export { listCatalogConflicts, resolveCatalogConflict };
