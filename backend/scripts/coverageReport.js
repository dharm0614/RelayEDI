import dotenv from "dotenv";
dotenv.config();
import { pool, query } from "../lib/db.js";
import { isValidGtin } from "../lib/gtin.js";
import { invalidateProductCache, matchInvoiceItems } from "../services/upcMatcher.js";
import {
  COVERAGE_INVOICE_LINES,
  MEXICAN_INVOICE_LINES,
  NATIONAL_INVOICE_LINES,
  scoreMatches,
} from "../db/invoiceFixtures.js";

async function score(lines) {
  const rows = [];
  for (const line of lines) {
    const matched = await matchInvoiceItems([{ item_name: line.item_name }]);
    const hit = matched[0].match;
    const ok = Boolean(hit.upc && (line.expect.test(hit.matched_name || "") || line.expect.test(hit.brand || "")));
    rows.push({
      category: line.category || null,
      item_name: line.item_name,
      ok,
      method: hit.match_method,
      name: hit.matched_name,
      brand: hit.brand,
    });
  }
  return { ...scoreMatches(rows), rows };
}

invalidateProductCache();
const total = (await query("SELECT COUNT(*)::int AS n FROM upc_database")).rows[0].n;
const fake = (await query("SELECT COUNT(*)::int AS n FROM upc_database WHERE source = 'go_upc_catalog'")).rows[0].n;
const sources = (await query("SELECT source, COUNT(*)::int AS n FROM upc_database GROUP BY 1 ORDER BY n DESC")).rows;
const cats = (await query("SELECT category, COUNT(*)::int AS n FROM upc_database GROUP BY 1 ORDER BY n DESC")).rows;
const sample = (await query("SELECT upc FROM upc_database TABLESAMPLE SYSTEM (8) LIMIT 400")).rows;
const valid = sample.filter((row) => isValidGtin(row.upc)).length;
const ethnic = (
  await query(
    `SELECT brand, COUNT(*)::int AS n FROM upc_database
     WHERE brand ~* 'goya|bimbo|jarritos|takis|jumex|valentina|tajin|marinela|modelo|topo chico|herdez|sabritas|barcel'
     GROUP BY 1 ORDER BY n DESC`
  )
).rows;

const national = await score(NATIONAL_INVOICE_LINES);
const mexican = await score(MEXICAN_INVOICE_LINES);
const coverage = await score(COVERAGE_INVOICE_LINES);

const report = {
  total,
  fake,
  gtin_sample_valid_pct: sample.length ? valid / sample.length : 0,
  sources,
  categories: cats,
  ethnic_brands: ethnic,
  national,
  mexican,
  coverage,
};
console.log(JSON.stringify(report, null, 2));
await pool.end();
