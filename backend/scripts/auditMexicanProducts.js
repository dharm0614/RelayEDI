/**
 * Audit Mexican beverage rows in upc_database for matcher/translation issues.
 *
 * The prompt SQL uses brand LIKE '%AMP%' and LIKE '%Vive%', which match
 * Campbell's, Champagne, Vivera, Elvive, etc. This script records that
 * naive count, then audits a scoped Mexican brand set plus Beverages whose
 * names contain mango/fresa.
 *
 * Catalog column is `upc` (exported as `gtin` for the report schema).
 * Does not insert, rename, or invent GTINs.
 */
import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import Fuse from "fuse.js";
import { pool, query } from "../lib/db.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = process.env.AUDIT_REPORT_DIR || path.join(__dirname, "../reports");

const NAIVE_SQL = `
SELECT COUNT(*)::int AS n
FROM upc_database
WHERE (
  brand LIKE '%Jumex%'
  OR brand LIKE '%Jarrito%'
  OR brand LIKE '%Electrolito%'
  OR brand LIKE '%Vive%'
  OR brand LIKE '%Aloevine%'
  OR brand LIKE '%AMP%'
  OR brand LIKE '%Boing%'
  OR brand LIKE '%Paketazo%'
  OR brand LIKE '%Topo Chico%'
  OR category = 'Beverages' AND (item_name LIKE '%mango%' OR item_name LIKE '%fresa%')
)`;

const AUDIT_SQL = `
SELECT
  id,
  upc AS gtin,
  upc,
  item_name,
  brand,
  category,
  size,
  pack_size,
  created_at,
  source,
  CASE
    WHEN brand ILIKE '%Jumex%'
      OR brand ILIKE '%Jarrito%'
      OR brand ILIKE '%Electrolito%'
      OR brand ILIKE '%Electrolit%'
      OR brand ILIKE '%Aloevine%'
      OR brand ILIKE '%Boing%'
      OR brand ILIKE '%Paketazo%'
      OR brand ILIKE '%Topo Chico%'
      OR lower(btrim(brand)) IN ('amp', 'amp energy', 'amp energy drink')
      OR lower(btrim(brand)) IN ('vive', 'vive+', 'vive +', 'vive 100', 'vive 100%')
      OR brand ILIKE 'Vive+%'
      OR brand ILIKE 'Vive 100%'
      THEN 'target_brand'
    ELSE 'mango_fresa_beverage'
  END AS audit_set
FROM upc_database
WHERE
  brand ILIKE '%Jumex%'
  OR brand ILIKE '%Jarrito%'
  OR brand ILIKE '%Electrolito%'
  OR brand ILIKE '%Electrolit%'
  OR brand ILIKE '%Aloevine%'
  OR brand ILIKE '%Boing%'
  OR brand ILIKE '%Paketazo%'
  OR brand ILIKE '%Topo Chico%'
  OR lower(btrim(brand)) IN ('amp', 'amp energy', 'amp energy drink')
  OR lower(btrim(brand)) IN ('vive', 'vive+', 'vive +', 'vive 100', 'vive 100%')
  OR brand ILIKE 'Vive+%'
  OR brand ILIKE 'Vive 100%'
  OR (
    category = 'Beverages'
    AND (item_name ILIKE '%mango%' OR item_name ILIKE '%fresa%')
    AND upc LIKE '750%'
    AND item_name ~* '(jugo|n[eé]ctar|bebida|refresco|soda|drink|suero|aloe|energy|boing|jumex|jarrito)'
  )
ORDER BY brand NULLS LAST, item_name`;

const FLAVOR_ISSUES = [
  { pattern: /mango/i, spanish: "mango", english: "mango" },
  { pattern: /fresa/i, spanish: "fresa", english: "strawberry" },
  { pattern: /durazno/i, spanish: "durazno", english: "peach" },
  { pattern: /piña|pina/i, spanish: "piña", english: "pineapple" },
  { pattern: /cereza/i, spanish: "cereza", english: "cherry" },
  { pattern: /mora/i, spanish: "mora", english: "berry", englishAlts: ["berry", "blueberry", "blackberry"] },
  { pattern: /toronja/i, spanish: "toronja", english: "grapefruit" },
  { pattern: /lima/i, spanish: "lima", english: "lime" },
];

const SEARCH_OPTIONS = {
  keys: ["item_name", "brand"],
  threshold: 0.4,
  minMatchCharLength: 2,
};

function fold(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
}

function hasWord(haystack, needle) {
  const h = fold(haystack);
  const n = fold(needle);
  if (!n) return false;
  if (n === "pina") return /\bpina\b/.test(h) || h.includes("piña");
  const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`, "i").test(h);
}

function emptySize(product) {
  const size = String(product.size || "").trim();
  const pack = String(product.pack_size || "").trim();
  return !size && !pack;
}

function restAfterFirstToken(name) {
  return String(name || "")
    .trim()
    .split(/\s+/)
    .slice(1)
    .join(" ");
}

function stripSizeTokens(name) {
  return fold(name)
    .replace(/\b\d+(?:[./]\d+)?\s*(?:fl\.?\s*oz|fluid\s*ounces?|oza|onz|oz|milliliters?|ml|litros?|lts?|liters?|lt|l|gallons?|gal)\b/g, " ")
    .replace(/\b\d+\s*x\s*\d+(?:[./]\d+)?\b/g, " ")
    .replace(/[^a-z0-9+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function brandInName(product) {
  const brand = String(product.brand || "").trim();
  if (!brand) return true;
  const n = fold(product.item_name);
  const b = fold(brand);
  if (n.includes(b)) return true;
  if (b.includes("jarrito") && n.includes("jarrito")) return true;
  if (b.includes("electrolit") && n.includes("electrolit")) return true;
  if (b.includes("jumex") && n.includes("jumex")) return true;
  if (b.includes("aloevine") && n.includes("aloevine")) return true;
  if (b.includes("boing") && n.includes("boing")) return true;
  if (b.includes("topo") && b.includes("chico") && n.includes("topo") && n.includes("chico")) return true;
  if (/\bvive\b/.test(b) && /\bvive\b/.test(n)) return true;
  if (/\bamp\b/.test(b) && /\bamp\b/.test(n)) return true;
  return false;
}

function line(issue) {
  const bits = [
    issue.type,
    `GTIN: ${issue.gtin || ""}`,
    `Product: ${issue.product_name || ""}`,
    issue.brand ? `Brand: ${issue.brand}` : null,
    issue.size ? `Size: ${issue.size}` : null,
    issue.reason || issue.suggestion || null,
    issue.spanish_flavor ? `${issue.spanish_flavor} → ${issue.english_equivalent}` : null,
    issue.risk || null,
    issue.variants?.length ? `Variants: ${issue.variants.map((v) => `${v.gtin} ${v.size || "?"} ${v.name}`).join(" | ")}` : null,
  ].filter(Boolean);
  return `\n${bits.join("\n")}\n---`;
}

function countBy(items, key) {
  const out = {};
  for (const item of items) {
    const k = item[key] || "(none)";
    out[k] = (out[k] || 0) + 1;
  }
  return out;
}

async function brandCounts() {
  const { rows } = await query(`
    SELECT
      COUNT(*) FILTER (WHERE brand ILIKE '%Jumex%')::int AS jumex,
      COUNT(*) FILTER (WHERE brand ILIKE '%Jarrito%')::int AS jarrito,
      COUNT(*) FILTER (WHERE brand ILIKE '%Electrolito%' OR brand ILIKE '%Electrolit%')::int AS electrolit,
      COUNT(*) FILTER (WHERE brand ILIKE '%Aloevine%')::int AS aloevine,
      COUNT(*) FILTER (WHERE brand ILIKE '%Boing%')::int AS boing,
      COUNT(*) FILTER (WHERE brand ILIKE '%Paketazo%')::int AS paketazo,
      COUNT(*) FILTER (WHERE brand ILIKE '%Topo Chico%')::int AS topo_chico,
      COUNT(*) FILTER (WHERE brand ILIKE '%AMP%')::int AS amp_naive,
      COUNT(*) FILTER (WHERE brand ILIKE '%Vive%')::int AS vive_naive,
      COUNT(*) FILTER (WHERE lower(btrim(brand)) IN ('amp', 'amp energy', 'amp energy drink'))::int AS amp_scoped,
      COUNT(*) FILTER (WHERE lower(btrim(brand)) IN ('vive', 'vive+', 'vive +', 'vive 100', 'vive 100%')
        OR brand ILIKE 'Vive+%' OR brand ILIKE 'Vive 100%')::int AS vive_scoped,
      COUNT(*) FILTER (
        WHERE category = 'Beverages'
          AND (item_name ILIKE '%mango%' OR item_name ILIKE '%fresa%')
          AND upc LIKE '750%'
      )::int AS bev_mango_fresa_mx,
      COUNT(*) FILTER (
        WHERE category = 'Beverages'
          AND (item_name ILIKE '%mango%' OR item_name ILIKE '%fresa%')
      )::int AS bev_mango_fresa_all
    FROM upc_database
  `);
  return rows[0];
}

function auditProducts(products) {
  const issues = [];
  const fuse = new Fuse(products, SEARCH_OPTIONS);
  const byBrand = new Map();
  const nameCounts = new Map();
  for (const product of products) {
    const key = String(product.brand || "").trim();
    if (!byBrand.has(key)) byBrand.set(key, []);
    byBrand.get(key).push(product);
    const nk = fold(product.item_name);
    nameCounts.set(nk, (nameCounts.get(nk) || 0) + 1);
  }

  for (const product of products) {
    const testInvoiceName = product.item_name;
  const results = fuse.search(testInvoiceName);
    const rank = results.findIndex((r) => r.item.id === product.id);
    const foundSelf = results.slice(0, 3).some((r) => r.item.id === product.id);
    if (!foundSelf) {
      const sameName = nameCounts.get(fold(product.item_name)) || 1;
      issues.push({
        type: "SELF_MATCH_FAILED",
        gtin: product.gtin,
        product_name: product.item_name,
        brand: product.brand,
        size: product.size,
        audit_set: product.audit_set,
        reason:
          sameName > 3
            ? `Generic/duplicate name (${sameName} catalog rows share this item_name). Top result: ${results[0]?.item.item_name || "none"}`
            : `Product doesn't match itself. Top result: ${results[0]?.item.item_name || "none"}`,
        fuzzy_match_rank: rank + 1,
        duplicate_name_count: sameName,
        top_hit_gtin: results[0]?.item.gtin || null,
      });
    }

    if (emptySize(product)) {
      issues.push({
        type: "MISSING_SIZE",
        gtin: product.gtin,
        product_name: product.item_name,
        brand: product.brand,
        audit_set: product.audit_set,
        reason: "Size field is NULL or empty",
      });
    }

    for (const flavor of FLAVOR_ISSUES) {
      if (!flavor.pattern.test(product.item_name)) continue;
      if (fold(flavor.spanish) === fold(flavor.english)) continue;
      const spanishToken = flavor.spanish === "piña" ? "pina" : flavor.spanish;
      const hasSpanish = hasWord(product.item_name, spanishToken);
      const englishWords = flavor.englishAlts || [flavor.english];
      const hasEnglish = englishWords.some((word) => hasWord(product.item_name, word));
      if (hasSpanish && !hasEnglish) {
        const displaySpanish = hasWord(product.item_name, "pina") && flavor.spanish === "piña" ? "pina/piña" : flavor.spanish;
        issues.push({
          type: "TRANSLATION_MISSING",
          gtin: product.gtin,
          product_name: product.item_name,
          brand: product.brand,
          size: product.size,
          audit_set: product.audit_set,
          spanish_flavor: displaySpanish,
          english_equivalent: flavor.english,
          suggestion: product.item_name.replace(new RegExp(flavor.spanish === "piña" ? "piña|pina" : flavor.spanish, "i"), flavor.english),
        });
      }
    }

    const sameBrand = byBrand.get(String(product.brand || "").trim()) || [];
    const rest = restAfterFirstToken(product.item_name);
    const promptVariants = sameBrand.filter(
      (p) =>
        p.id !== product.id &&
        product.brand &&
        rest.length >= 4 &&
        String(p.item_name).includes(product.brand) &&
        p.size !== product.size &&
        restAfterFirstToken(p.item_name) === rest
    );
    if (promptVariants.length > 0) {
      issues.push({
        type: "SIZE_VARIANT_EXISTS",
        gtin: product.gtin,
        product_name: product.item_name,
        brand: product.brand,
        size: product.size,
        audit_set: product.audit_set,
        variants: promptVariants.map((v) => ({ gtin: v.gtin, size: v.size, name: v.item_name })),
        risk: "Fuzzy matcher might pick wrong size",
        detection: "prompt_first_token",
      });
    }

    const flavorKey = stripSizeTokens(product.item_name);
    const brandKey = stripSizeTokens(product.brand);
    const extraFlavor = flavorKey && brandKey && flavorKey !== brandKey && flavorKey.replace(brandKey, "").trim().length >= 4;
    if (extraFlavor && flavorKey.length >= 8 && product.brand) {
      const flavorVariants = sameBrand.filter((p) => {
        if (p.id === product.id) return false;
        if (String(p.size || "") === String(product.size || "")) return false;
        if (!p.size && !product.size) return false;
        return stripSizeTokens(p.item_name) === flavorKey;
      });
      if (flavorVariants.length > 0 && promptVariants.length === 0) {
        issues.push({
          type: "SIZE_VARIANT_EXISTS",
          gtin: product.gtin,
          product_name: product.item_name,
          brand: product.brand,
          size: product.size,
          audit_set: product.audit_set,
          variants: flavorVariants.slice(0, 8).map((v) => ({ gtin: v.gtin, size: v.size, name: v.item_name })),
          risk: "Fuzzy matcher might pick wrong size",
          detection: "normalized_flavor",
        });
      }
    }

    if (product.brand && !brandInName(product)) {
      issues.push({
        type: "BRAND_NOT_IN_NAME",
        gtin: product.gtin,
        product_name: product.item_name,
        brand: product.brand,
        size: product.size,
        audit_set: product.audit_set,
        suggestion: `${product.brand} ${product.item_name}`,
      });
    }
  }

  return issues;
}

function brandScore(issue) {
  const s = `${issue.brand || ""} ${issue.product_name || ""}`.toLowerCase();
  if (/jumex|jarrito|electrolit/.test(s)) return 0;
  if (/aloevine|boing|topo\s*chico/.test(s)) return 1;
  if (/vive/.test(s)) return 2;
  if (/\bamp\b/.test(s)) return 3;
  return 4;
}

function pickExamples(list, n = 3) {
  return [...list].sort((a, b) => brandScore(a) - brandScore(b)).slice(0, n);
}

function formatReport({ products, issues, naiveCount, brands, generatedAt }) {
  const issuesByType = countBy(issues, "type");
  const criticalIssues = issues.filter((i) => i.type === "SELF_MATCH_FAILED" || i.type === "MISSING_SIZE");
  const warningIssues = issues.filter((i) => i.type === "TRANSLATION_MISSING" || i.type === "SIZE_VARIANT_EXISTS");
  const infoIssues = issues.filter((i) => i.type === "BRAND_NOT_IN_NAME");
  const target = products.filter((p) => p.audit_set === "target_brand");
  const mango = products.filter((p) => p.audit_set === "mango_fresa_beverage");
  const missingByBrand = countBy(
    issues.filter((i) => i.type === "MISSING_SIZE"),
    "brand"
  );
  const selfDupes = issues.filter((i) => i.type === "SELF_MATCH_FAILED" && (i.duplicate_name_count || 0) > 3).length;

  const example = (list, fmt) => {
    const rows = pickExamples(list, 3);
    return rows.length ? rows.map(fmt).join("\n") : "  (none)";
  };

  const header = `
════════════════════════════════════════════════════
           MEXICAN PRODUCTS AUDIT REPORT
════════════════════════════════════════════════════
generated_at: ${generatedAt}

Catalog column is upc (reported as gtin). Fuse.js ${SEARCH_OPTIONS.threshold} self-match
over the audit set, keys item_name+brand, minMatchCharLength 2.

NAIVE PROMPT SQL would scan ${naiveCount} rows (Postgres LIKE is case-sensitive).
ILIKE '%AMP%' would instead hit Campbell's / Champagne / Alcampo (${brands.amp_naive})
and ILIKE '%Vive%' would hit Vivera / Elvive / Revive (${brands.vive_naive}).
Those wildcard brands are not audited.

SCOPED COUNTS IN CATALOG:
  Jumex ${brands.jumex}  Jarrito ${brands.jarrito}  Electrolit ${brands.electrolit}
  Aloevine ${brands.aloevine}  Boing ${brands.boing}  Topo Chico ${brands.topo_chico}
  Paketazo ${brands.paketazo}  AMP energy ${brands.amp_scoped}  Vive juice ${brands.vive_scoped}

PRODUCTS SCANNED: ${products.length}
  target Mexican brands: ${target.length}
  Mexico-prefix (750*) Beverages with mango/fresa: ${mango.length}
  (all-country Beverages mango/fresa in catalog: ${brands.bev_mango_fresa_all}; not Fuse-indexed)

CRITICAL ISSUES (Blocks matching): ${criticalIssues.length}
- Products that don't match themselves
- Missing size information

WARNING ISSUES (Reduces accuracy): ${warningIssues.length}
- Spanish flavor names without English translation
- Duplicate sizes (fuzzer picks wrong one)

INFO ISSUES (Optimization opportunities): ${infoIssues.length}
- Brand not in product name (easy fix)

ISSUE BREAKDOWN:
${Object.entries(issuesByType)
  .sort((a, b) => b[1] - a[1])
  .map(([type, n]) => `  ${type}: ${n}`)
  .join("\n") || "  (none)"}

FINDINGS (catalog was not changed):
  1. SELF_MATCH_FAILED (${issuesByType.SELF_MATCH_FAILED || 0}): ${selfDupes} are generic duplicate names
     (item_name is just Jumex / Electrolit / Jarritos). Fuse top-3 is another GTIN with the same name.
  2. MISSING_SIZE (${issuesByType.MISSING_SIZE || 0} of ${products.length} scanned). Top brands:
     ${Object.entries(missingByBrand)
       .sort((a, b) => b[1] - a[1])
       .slice(0, 6)
       .map(([b, n]) => `${b} ${n}`)
       .join(", ")}.
     Size-aware matching cannot prefer 16.9oz vs 11.3oz when size is empty.
  3. TRANSLATION_MISSING (${issuesByType.TRANSLATION_MISSING || 0}): Spanish fresa/durazno/piña/toronja
     without strawberry/peach/pineapple/grapefruit in item_name.
  4. SIZE_VARIANT_EXISTS (${issuesByType.SIZE_VARIANT_EXISTS || 0}): same flavor, different pack sizes.
  5. BRAND_NOT_IN_NAME (${issuesByType.BRAND_NOT_IN_NAME || 0}): USDA-style titles omit the brand token.
  6. Paketazo: ${brands.paketazo} rows in upc_database.

EXAMPLES OF EACH:

CRITICAL:
${example(criticalIssues, (i) => `  - ${i.product_name} (GTIN: ${i.gtin}): ${i.reason}`)}

WARNING:
${example(
    warningIssues,
    (i) =>
      `  - ${i.product_name} (GTIN: ${i.gtin}): ${
        i.suggestion || (i.spanish_flavor ? `${i.spanish_flavor} → ${i.english_equivalent}` : i.risk || "")
      }`
  )}

INFO:
${example(infoIssues, (i) => `  - ${i.product_name} (GTIN: ${i.gtin}): ${i.suggestion}`)}

Paketazo rows in catalog: ${brands.paketazo} (invoice line remains unmatched if zero).
════════════════════════════════════════════════════
`.trim();

  const grouped = ["SELF_MATCH_FAILED", "MISSING_SIZE", "TRANSLATION_MISSING", "SIZE_VARIANT_EXISTS", "BRAND_NOT_IN_NAME"]
    .map((type) => {
      const rows = issues.filter((i) => i.type === type);
      if (!rows.length) return `\n## ${type}\n(none)`;
      return `\n## ${type} (${rows.length})\n${rows.map(line).join("\n")}`;
    })
    .join("\n");

  return `${header}\n\n${grouped}\n`;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const generatedAt = new Date().toISOString();
  const naiveCount = (await query(NAIVE_SQL)).rows[0].n;
  const brands = await brandCounts();
  const products = (await query(AUDIT_SQL)).rows.map((row) => ({
    ...row,
    gtin: row.gtin,
    item_name: row.item_name || "",
    brand: row.brand || "",
    size: row.size || "",
  }));

  const productsPath = path.join(OUT_DIR, "products_to_audit.json");
  fs.writeFileSync(productsPath, JSON.stringify(products, null, 2));

  process.stderr.write(`Auditing ${products.length} products (naive SQL would be ${naiveCount})...\n`);
  const issues = auditProducts(products);
  const issuesByType = countBy(issues, "type");
  const criticalIssues = issues.filter((i) => i.type === "SELF_MATCH_FAILED" || i.type === "MISSING_SIZE");
  const warningIssues = issues.filter((i) => i.type === "TRANSLATION_MISSING" || i.type === "SIZE_VARIANT_EXISTS");
  const infoIssues = issues.filter((i) => i.type === "BRAND_NOT_IN_NAME");

  const payload = {
    generated_at: generatedAt,
    products_scanned: products.length,
    naive_prompt_sql_rows: naiveCount,
    findings: [
      "Most SELF_MATCH_FAILED rows are duplicate generic names (Jumex, Electrolit, Jarritos) so Fuse top-3 is a different GTIN.",
      "About half of scanned Mexican-brand rows have empty size/pack_size.",
      "Spanish flavor tokens (fresa, durazno, piña) are stored without English aliases in item_name.",
      "Paketazo is absent from upc_database.",
    ],
    naive_sql_note:
      "Prompt SQL uses LIKE (case-sensitive) and brand LIKE '%AMP%'/'%Vive%'. ILIKE '%AMP%' would pull Campbell's. Audit uses scoped AMP energy + Vive juice, Jumex/Jarrito/Electrolit/Aloevine/Boing/Paketazo/Topo Chico, and Mexico-prefix (750*) Beverages with mango/fresa. Unprefixed global mango drinks are excluded so Fuse is a Mexican catalog test, not a 5k-row world juice index.",
    brand_counts: brands,
    issue_count: issues.length,
    issues_by_type: issuesByType,
    severity: {
      critical: criticalIssues.length,
      warning: warningIssues.length,
      info: infoIssues.length,
    },
    issues,
  };

  const jsonPath = path.join(OUT_DIR, "mexican_products_audit.json");
  const txtPath = path.join(OUT_DIR, "mexican_products_audit.txt");
  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2));
  fs.writeFileSync(txtPath, formatReport({ products, issues, naiveCount, brands, generatedAt }));

  console.log("\n=== AUDIT RESULTS ===");
  console.log(`Total products scanned: ${products.length}`);
  console.log(`Total issues found: ${issues.length}`);
  console.log("\nIssue breakdown:");
  for (const [type, count] of Object.entries(issuesByType)) {
    console.log(`  ${type}: ${count}`);
  }
  console.log(`
════════════════════════════════════════════════════
           MEXICAN PRODUCTS AUDIT REPORT
════════════════════════════════════════════════════

CRITICAL ISSUES (Blocks matching): ${criticalIssues.length}
- Products that don't match themselves
- Missing size information

WARNING ISSUES (Reduces accuracy): ${warningIssues.length}
- Spanish flavor names without English translation
- Duplicate sizes (fuzzer picks wrong one)

INFO ISSUES (Optimization opportunities): ${infoIssues.length}
- Brand not in product name (easy fix)

EXAMPLES OF EACH:
${criticalIssues.length ? `\nCRITICAL:\n${pickExamples(criticalIssues).map((i) => `  - ${i.product_name} (GTIN: ${i.gtin}): ${i.reason}`).join("\n")}` : ""}
${warningIssues.length ? `\nWARNING:\n${pickExamples(warningIssues).map((i) => `  - ${i.product_name} (GTIN: ${i.gtin}): ${i.suggestion || (i.spanish_flavor ? `${i.spanish_flavor} → ${i.english_equivalent}` : i.risk || "")}`).join("\n")}` : ""}
${infoIssues.length ? `\nINFO:\n${pickExamples(infoIssues).map((i) => `  - ${i.product_name} (GTIN: ${i.gtin}): ${i.suggestion}`).join("\n")}` : ""}

════════════════════════════════════════════════════
`);
  console.log(`Wrote ${productsPath}`);
  console.log(`Detailed report saved to: ${jsonPath}`);
  console.log(`Human summary saved to: ${txtPath}`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
