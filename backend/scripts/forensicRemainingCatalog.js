/**
 * Catalog neighbors + matcher dry-run for remaining unmatched invoice 23 lines.
 */
import dotenv from "dotenv";
dotenv.config();
import { pool, query } from "../lib/db.js";
import { extractSize, normalizeSizeValue, sizesCompatible } from "../services/sizeExtractorService.js";
import { invalidateProductCache, matchInvoiceItems } from "../services/upcMatcher.js";

const INVOICE_ID = Number(process.env.INVOICE_ID || 23);

function fold(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

async function neighbors(name, size) {
  const n = fold(name);
  const tokens = n.split(/\s+/).filter((t) => t.length >= 4 && !/^\d+$/.test(t));
  const brand = tokens[0] || n.slice(0, 8);
  const { rows } = await query(
    `SELECT upc, item_name, brand, size, pack_size, source, left(coalesce(description,''), 120) AS description
     FROM upc_database
     WHERE source IS DISTINCT FROM 'generated'
       AND (item_name ILIKE $1 OR brand ILIKE $1 OR coalesce(name_normalized,'') ILIKE $1)
     ORDER BY weight DESC NULLS LAST
     LIMIT 40`,
    [`%${brand}%`]
  );
  const printed = size || extractSize(name);
  return rows.map((row) => {
    const catalogSize = normalizeSizeValue(row.size) || extractSize(row.item_name) || extractSize(row.pack_size) || null;
    const compat = printed && catalogSize ? sizesCompatible(printed, catalogSize) : null;
    return {
      upc: row.upc,
      item_name: row.item_name,
      brand: row.brand,
      size: catalogSize,
      pack_size: row.pack_size,
      source: row.source,
      compat,
      description: row.description,
    };
  });
}

const unmatched = (
  await query(
    `SELECT id, item_name, product_size FROM invoice_items
     WHERE invoice_id = $1 AND (matched_upc IS NULL OR btrim(matched_upc)='')
     ORDER BY id`,
    [INVOICE_ID]
  )
).rows;

invalidateProductCache();
const out = [];
for (const item of unmatched) {
  const catalog = await neighbors(item.item_name, item.product_size);
  const hit = (await matchInvoiceItems([{ item_name: item.item_name, size: item.product_size }], { liveRemote: false }))[0]?.match;
  out.push({
    id: item.id,
    item_name: item.item_name,
    size: item.product_size,
    dry_run: hit?.upc
      ? { upc: hit.upc, method: hit.match_method, name: hit.matched_name, note: hit.match_note }
      : null,
    same_volume: catalog.filter((r) => r.compat > 0).slice(0, 8),
    conflict_sizes: [...new Set(catalog.filter((r) => r.compat < 0).map((r) => r.size))].slice(0, 10),
    catalog_count: catalog.length,
    sample: catalog.slice(0, 6).map((r) => ({ upc: r.upc, name: r.item_name, size: r.size, compat: r.compat })),
  });
}
console.log(JSON.stringify(out, null, 2));
await pool.end();
