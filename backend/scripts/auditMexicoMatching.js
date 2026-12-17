/**
 * Audit Mexico Central 27-line matching against upc_database.
 * Usage: node scripts/auditMexicoMatching.js
 */
import dotenv from "dotenv";
dotenv.config();

import Fuse from "fuse.js";
import { pool, query } from "../lib/db.js";
import {
  catalogCandidates,
  matchInvoiceItems,
  searchNameFor,
  invalidateProductCache,
} from "../services/upcMatcher.js";
import { extractSize, normalizeSizeValue, sizesCompatible } from "../services/sizeExtractorService.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";

const LINES = [
  { invoice: "2000001", item_name: "JUMEX LATA MANGO 12X16.9oz", size: "16.9oz", bulk: "12x16.9oz", price: 8.00 },
  { invoice: "2000001", item_name: "JUMEX LATA FRESA/BANANA 12X16.9oz", size: "16.9oz", bulk: "12x16.9oz", price: 8.00 },
  { invoice: "2000001", item_name: "JUMEX LATA DURAZNO 12X16.9oz", size: "16.9oz", bulk: "12x16.9oz", price: 8.00 },
  { invoice: "2000001", item_name: "JUMEX LATA COCO Y PINA 12x16.9oz", size: "16.9oz", bulk: "12x16.9oz", price: 8.00 },
  { invoice: "2000001", item_name: "JARRITO MANDARINA 24X13oz", size: "13oz", bulk: "24x13oz", price: 9.00 },
  { invoice: "2000001", item_name: "JARRITO TAMARINDO 24x13oz", size: "13oz", bulk: "24x13oz", price: 9.00 },
  { invoice: "2000001", item_name: "ALOEVINE SABOR PINA 20X500 ML", size: "500ml", bulk: "20x500ml", price: 9.00 },
  { invoice: "2000001", item_name: "ALOEVINE SABOR MANGO 20X500", size: "500ml", bulk: "20x500ml", price: 9.00 },
  { invoice: "2000001", item_name: "ALOEVINE SABOR MANGO 12X1.5LT", size: "1.5L", bulk: "12x1.5L", price: 10.00 },
  { invoice: "2000001", item_name: "ALOEVINE SABOR PINA 12X1.5LT", size: "1.5L", bulk: "12x1.5L", price: 10.00 },
  { invoice: "2000001", item_name: "JARRITO AGUA MINERAL 24x12.5oz", size: "12.5oz", bulk: "24x12.5oz", price: 9.00 },
  { invoice: "2000001", item_name: "RAPTOR ENERGY DRINK PLASTIC 24/20oz", size: "20oz", bulk: "24x20oz", price: 11.00 },
  { invoice: "2000001", item_name: "VOLT BLUE ENERGY BLUEBERRY 15X16 OZ", size: "16oz", bulk: "15x16oz", price: 12.00 },
  { invoice: "2000001", item_name: "ELECTROLIT BEBIDA MORA AZUL 12/625ml", size: "625ml", bulk: "12x625ml", price: 12.00 },
  { invoice: "2000001", item_name: "ELECTROLIT BEBIDA CHERRY ICE 12/625", size: "625ml", bulk: "12x625ml", price: 12.00 },
  { invoice: "2000001", item_name: "ELECTROLIT SABOR TORONJA 12/625 ML", size: "625ml", bulk: "12x625ml", price: 12.00 },
  { invoice: "2000001", item_name: "VIVE 100% MORA-AZUL BEBIDA ENERGETICA 24/16.09 OZ", size: "16.09oz", bulk: "24x16.09oz", price: 13.00 },
  { invoice: "2000001", item_name: "VIVE 100% ORIGINAL VERDE BEBIDA ENERGETICA 24/16.09 OZ", size: "16.09oz", bulk: "24x16.09oz", price: 13.00 },
  { invoice: "2000001", item_name: "AMP 365 ENERGY DRINK PLASTICA 12/500ml (LIMON)", size: "500ml", bulk: "12x500ml", price: 7.00 },
  { invoice: "2000001", item_name: "TOPOCHICO 24X12 OZ vidrio", size: "12oz", bulk: "24x12oz", price: 14.00 },
  { invoice: "2000001", item_name: "FOCO COCO QUEMADO 24/17.6oz", size: "17.6oz", bulk: "24x17.6oz", price: 15.00 },
  { invoice: "2000001", item_name: "BOING TETRA DURAZNO 12/1 LT", size: "1L", bulk: "12x1L", price: 12.00 },
  { invoice: "2000002", item_name: "SPRITE MEXICANO 24X500 OZ MEDIO LITRO", size: "500ml", bulk: "24x500ml", price: null },
  { invoice: "2000002", item_name: "SQUIRT MEXICANO 24X12 OZ", size: "12oz", bulk: "24x12oz", price: null },
  { invoice: "2000002", item_name: "NATURAS LATA MANZANA 24X11.3oz", size: "11.3oz", bulk: "24x11.3oz", price: null },
  { invoice: "2000002", item_name: "PEPSI COLA 24X12 OZ", size: "12oz", bulk: "24x12oz", price: null },
  { invoice: "2000002", item_name: "PAKETAZO VERDE GRANDE", size: null, bulk: null, price: null },
];

function catalogSize(row) {
  return normalizeSizeValue(row?.size) || extractSize(row?.item_name) || extractSize(row?.pack_size) || null;
}

async function brandDump(label, like) {
  const total = (
    await query(
      `SELECT COUNT(*)::int AS n FROM upc_database
       WHERE source NOT IN ('generated','user_correction')
         AND (lower(item_name) LIKE $1 OR lower(COALESCE(brand,'')) LIKE $1)`,
      [like]
    )
  ).rows[0].n;
  const sized = (
    await query(
      `SELECT COALESCE(NULLIF(size,''), 'null') AS size, COUNT(*)::int AS n
       FROM upc_database
       WHERE source NOT IN ('generated','user_correction')
         AND (lower(item_name) LIKE $1 OR lower(COALESCE(brand,'')) LIKE $1)
       GROUP BY 1 ORDER BY n DESC LIMIT 12`,
      [like]
    )
  ).rows;
  const sample = (
    await query(
      `SELECT upc, left(item_name,70) AS item_name, size, pack_size, brand, source, weight
       FROM upc_database
       WHERE source NOT IN ('generated','user_correction')
         AND (lower(item_name) LIKE $1 OR lower(COALESCE(brand,'')) LIKE $1)
       ORDER BY weight DESC NULLS LAST LIMIT 8`,
      [like]
    )
  ).rows;
  return { label, like, total, sized, sample };
}

async function pepsi12() {
  return (
    await query(
      `SELECT upc, left(item_name,80) AS item_name, size, pack_size, brand, weight, source
       FROM upc_database
       WHERE source NOT IN ('generated','user_correction')
         AND (lower(item_name) LIKE '%pepsi%' OR lower(COALESCE(brand,'')) LIKE '%pepsi%')
         AND (
           COALESCE(size,'') ILIKE '%12oz%'
           OR COALESCE(size,'') ILIKE '%12 oz%'
           OR COALESCE(size,'') IN ('355ml','12oz','12 oz')
           OR item_name ILIKE '%12oz%'
           OR item_name ILIKE '%12 oz%'
           OR item_name ILIKE '%355ml%'
         )
       ORDER BY weight DESC NULLS LAST
       LIMIT 20`
    )
  ).rows;
}

async function jumex169() {
  return (
    await query(
      `SELECT upc, left(item_name,80) AS item_name, size, pack_size, brand, weight, source
       FROM upc_database
       WHERE source NOT IN ('generated','user_correction')
         AND (lower(item_name) LIKE '%jumex%' OR lower(COALESCE(brand,'')) LIKE '%jumex%')
         AND (
           COALESCE(size,'') ILIKE '%16.9%'
           OR item_name ILIKE '%16.9%'
           OR COALESCE(size,'') ILIKE '%500ml%'
         )
       ORDER BY weight DESC NULLS LAST
       LIMIT 20`
    )
  ).rows;
}

async function diagnoseLine(line) {
  const printed = extractSize(line.item_name) || normalizeSizeValue(line.size);
  const queryName = searchNameFor(line.item_name);
  const candidates = await catalogCandidates(line.item_name);
  const sizedHits = candidates.filter((row) => {
    const catalog = catalogSize(row);
    return printed && catalog && sizesCompatible(printed, catalog) > 0;
  });
  const fuse = new Fuse(
    candidates.map((row) => ({
      ...row,
      item_name: String(row.item_name || "").replace(/\s+/g, " ").trim(),
      brand: String(row.brand || "").replace(/\s+/g, " ").trim(),
      size: String(row.size || "").replace(/\s+/g, " ").trim(),
      haystack: [row.brand, row.item_name, row.size, row.pack_size, row.description].filter(Boolean).join(" "),
    })),
    {
      keys: [
        { name: "haystack", weight: 0.28 },
        { name: "item_name", weight: 0.32 },
        { name: "brand", weight: 0.15 },
        { name: "description", weight: 0.05 },
        { name: "size", weight: 0.2 },
      ],
      threshold: 0.4,
      includeScore: true,
      ignoreLocation: true,
    }
  );
  const fuseQuery = printed ? `${queryName} ${printed}` : queryName;
  const fuse04 = fuse.search(fuseQuery).slice(0, 5).map((row) => ({
    score: Number((row.score ?? 1).toFixed(4)),
    upc: row.item.upc,
    name: row.item.item_name,
    size: catalogSize(row.item),
    affinity: printed && catalogSize(row.item) ? sizesCompatible(printed, catalogSize(row.item)) : 0,
  }));
  const fuse72 = new Fuse(candidates.map((row) => ({
    ...row,
    haystack: [row.brand, row.item_name, row.size, row.pack_size, row.description].filter(Boolean).join(" "),
  })), {
    keys: [
      { name: "haystack", weight: 0.28 },
      { name: "item_name", weight: 0.32 },
      { name: "brand", weight: 0.15 },
      { name: "description", weight: 0.05 },
      { name: "size", weight: 0.2 },
    ],
    threshold: 0.72,
    includeScore: true,
    ignoreLocation: true,
  });
  const fuse72top = fuse72.search(fuseQuery).slice(0, 5).map((row) => ({
    score: Number((row.score ?? 1).toFixed(4)),
    upc: row.item.upc,
    name: row.item.item_name,
    size: catalogSize(row.item),
    affinity: printed && catalogSize(row.item) ? sizesCompatible(printed, catalogSize(row.item)) : 0,
  }));
  const matched = (await matchInvoiceItems([{ item_name: line.item_name, size: line.size }], { liveRemote: false }))[0]
    .match;
  let why = "matched";
  if (!matched?.upc) {
    if (!candidates.length) why = "catalogCandidates returned 0 rows";
    else if (!sizedHits.length && printed) why = `candidate pool (${candidates.length}) has no size-compatible ${printed} row`;
    else if (fuse04.length && fuse04.every((row) => row.affinity <= 0) && printed) {
      why = `Fuse 0.4 hits exist but none have compatible size ${printed} (size gate dropped them)`;
    } else if (!fuse04.length) why = `Fuse 0.4 returned 0 hits for query "${queryName}" (threshold too tight or name mismatch)`;
    else why = "flavor/packaging/size filters rejected Fuse hits";
  }
  return {
    ...line,
    printed,
    queryName,
    candidateCount: candidates.length,
    sizedCompatibleInPool: sizedHits.length,
    fuse04,
    fuse72top,
    match: {
      upc: matched?.upc || null,
      name: matched?.matched_name || null,
      method: matched?.match_method,
      confidence: matched?.confidence,
      candidates: (matched?.candidates || []).slice(0, 3),
    },
    why,
  };
}

async function main() {
  invalidateProductCache();
  await query(`DELETE FROM upc_name_aliases WHERE name_normalized = ANY($1::text[])`, [
    LINES.map((line) => normalizeName(line.item_name)),
  ]);
  const catalog = (await query("SELECT COUNT(*)::int AS n FROM upc_database")).rows[0].n;
  const brands = await Promise.all([
    brandDump("Pepsi", "%pepsi%"),
    brandDump("Jumex", "%jumex%"),
    brandDump("Jarritos", "%jarrito%"),
    brandDump("Electrolit", "%electrolit%"),
    brandDump("Coca-Cola", "%coca%cola%"),
    brandDump("Sprite", "%sprite%"),
  ]);
  const pepsiSized = await pepsi12();
  const jumexSized = await jumex169();
  const rows = [];
  for (const line of LINES) {
    rows.push(await diagnoseLine(line));
  }
  const knownHits = rows.filter((row) => row.sizedCompatibleInPool > 0);
  const matchedKnown = knownHits.filter((row) => row.match.upc);
  const report = {
    catalog,
    brands,
    pepsi_12oz_in_db: pepsiSized,
    jumex_16_9_or_500ml_in_db: jumexSized,
    lines: rows,
    summary: {
      total: rows.length,
      matcher_assigned: rows.filter((row) => row.match.upc).length,
      known_size_in_candidate_pool: knownHits.length,
      known_size_matched: matchedKnown.length,
      known_size_missed: knownHits.filter((row) => !row.match.upc).map((row) => row.item_name),
    },
  };
  console.log(JSON.stringify(report, null, 2));
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
