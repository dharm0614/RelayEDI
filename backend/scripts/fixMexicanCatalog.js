/**
 * Bulk-fix Mexican catalog rows: sizes, brand prefixes, Spanish flavor
 * aliases, and duplicate generic names.
 *
 * Does not invent volumes or GTINs. Prompt SQL used `gtin` and exact
 * brand = 'Jumex' / 'Electrolito' / 'Jarrito'; this catalog uses `upc`
 * and mixed case Jumex / Jarritos / Electrolit. Idempotent. Skips
 * user_correction rows.
 */
import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool, query } from "../lib/db.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { extractSize } from "../services/sizeExtractorService.js";
import { invalidateProductCache } from "../services/upcMatcher.js";
import { cacheDel } from "../services/cacheService.js";
import { UPC_CACHE_KEY } from "../lib/config.js";
import { latinLetterRatio } from "../lib/catalogName.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = process.env.AUDIT_REPORT_DIR || path.join(__dirname, "../reports");

const TARGET_WHERE = `
  source IS DISTINCT FROM 'user_correction'
  AND (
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
  )
`;

const FLAVOR_RULES = [
  { re: /\bmora\s+azul\b/gi, en: "blueberry" },
  { re: /\bfresa\b/gi, en: "strawberry" },
  { re: /\bdurazno\b/gi, en: "peach" },
  { re: /\bpi[nñ]a\b/gi, en: "pineapple" },
  { re: /\bcereza\b/gi, en: "cherry" },
  { re: /\btoronja\b/gi, en: "grapefruit" },
  { re: /\blim[oó]n\b/gi, en: "lemon" },
  { re: /\blima\b/gi, en: "lime" },
  { re: /\bmora\b/gi, en: "blackberry" },
  { re: /\bsand[ií]a\b/gi, en: "watermelon" },
  { re: /\bnaranja\b/gi, en: "orange" },
  { re: /\bmandarina\b/gi, en: "mandarin" },
  { re: /\btamarindo\b/gi, en: "tamarind" },
  { re: /\bguan[aá]bana\b/gi, en: "soursop" },
  { re: /\bcoco\b/gi, en: "coconut" },
  { re: /\bfraise\b/gi, en: "strawberry" },
  { re: /\bbanane\b/gi, en: "banana" },
  { re: /\bbroskev\b/gi, en: "peach" },
];

const LATIN_NAMES_BY_UPC = {
  "7501013100990": "Jumex Coconut Pineapple Nectar 500ml",
  "7501013100907": "Jumex Unico Fresco Granada 500ml",
};

function fold(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
}

function hasWord(haystack, needle) {
  const n = fold(needle).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!n) return false;
  return new RegExp(`\\b${n}\\b`, "i").test(fold(haystack));
}

function looksLikeVolume(value) {
  return /^\d+(?:\.\d+)?(?:oz|ml|l|gal)$/i.test(String(value || "").replace(/\s+/g, ""));
}

function extractVolume(product) {
  for (const raw of [product.item_name, product.pack_size, product.description]) {
    const got = extractSize(raw);
    if (got && looksLikeVolume(got)) return got;
    const mlt = String(raw || "").match(/(\d{2,4})\s*mlt\b/i);
    if (mlt) return Number(mlt[1]) === 1000 ? "1L" : `${mlt[1]}ml`;
  }
  return null;
}

function emptySize(product) {
  return !String(product.size || "").trim();
}

function nameHasBrand(name, brand) {
  const n = fold(name);
  const b = fold(brand);
  if (!b) return true;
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

function applyTranslations(name) {
  let out = String(name || "");
  for (const rule of FLAVOR_RULES) {
    rule.re.lastIndex = 0;
    if (!rule.re.test(out)) continue;
    if (hasWord(out, rule.en)) continue;
    if (rule.en === "blackberry" && hasWord(out, "blueberry")) continue;
    rule.re.lastIndex = 0;
    out = out.replace(rule.re, (match) => `${match}/${rule.en}`);
  }
  return out;
}

function brandFamily(brand) {
  const b = fold(brand);
  if (b.includes("jumex")) return "jumex";
  if (b.includes("jarrito")) return "jarritos";
  if (b.includes("electrolit")) return "electrolit";
  if (b.includes("aloevine")) return "aloevine";
  if (b.includes("boing")) return "boing";
  if (b.includes("topo") && b.includes("chico")) return "topo chico";
  if (b.includes("vive")) return "vive";
  if (/\bamp\b/.test(b)) return "amp";
  return b;
}

async function loadTarget() {
  const { rows } = await query(
    `SELECT id, upc, item_name, brand, size, pack_size, description, source
     FROM upc_database
     WHERE ${TARGET_WHERE}
     ORDER BY id`
  );
  return rows;
}

async function flushNames(batch) {
  if (!batch.length) return 0;
  const result = await query(
    `UPDATE upc_database AS d
     SET item_name = v.item_name,
         name_normalized = v.name_normalized,
         updated_at = now()
     FROM unnest($1::int[], $2::text[], $3::text[]) AS v(id, item_name, name_normalized)
     WHERE d.id = v.id`,
    [batch.map((r) => r.id), batch.map((r) => r.item_name), batch.map((r) => r.name_normalized)]
  );
  return result.rowCount;
}

async function flushSizes(batch) {
  if (!batch.length) return 0;
  const result = await query(
    `UPDATE upc_database AS d
     SET size = v.size,
         pack_size = CASE
           WHEN d.pack_size IS NULL OR btrim(d.pack_size) = '' THEN v.size
           ELSE d.pack_size
         END,
         updated_at = now()
     FROM unnest($1::int[], $2::text[]) AS v(id, size)
     WHERE d.id = v.id`,
    [batch.map((r) => r.id), batch.map((r) => r.size)]
  );
  return result.rowCount;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const generatedAt = new Date().toISOString();
  const beforeRows = await loadTarget();
  const before = {
    rows: beforeRows.length,
    missing_size: beforeRows.filter((r) => emptySize(r) && !String(r.pack_size || "").trim()).length,
    brand_missing: beforeRows.filter((r) => r.brand && !nameHasBrand(r.item_name, r.brand)).length,
  };

  await query("BEGIN");
  try {
    const sizeCandidates = (
      await query(
        `SELECT id, upc, item_name, brand, size, pack_size, description
         FROM upc_database
         WHERE source IS DISTINCT FROM 'user_correction'
           AND (size IS NULL OR btrim(size) = '')
           AND (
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
             OR upc LIKE '750%'
           )`
      )
    ).rows;

    const sizeBatch = [];
    const sizeExamples = [];
    for (const row of sizeCandidates) {
      if (!emptySize(row)) continue;
      const size = extractVolume(row);
      if (!size) continue;
      sizeBatch.push({ id: row.id, size });
      if (sizeExamples.length < 12) {
        sizeExamples.push({ upc: row.upc, item_name: row.item_name, size, from: row.pack_size || row.item_name });
      }
    }
    const sizesFilled = await flushSizes(sizeBatch);

    let branded = 0;
    let translated = 0;
    const nameBatch = [];
    const brandExamples = [];
    const flavorExamples = [];
    const afterSize = await loadTarget();
    for (const row of afterSize) {
      let name = String(row.item_name || "").replace(/\s+/g, " ").trim();
      const original = name;
      const latinName = LATIN_NAMES_BY_UPC[String(row.upc || "").trim()];
      if (latinName && latinLetterRatio(name) < 0.6) {
        name = latinName;
      }
      if (row.brand && !/^cargando/i.test(name) && name.length >= 2) {
        if (brandFamily(row.brand) === "topo chico") {
          name = name.replace(/topochico/gi, "Topo Chico").replace(/topo\s*chico/gi, "Topo Chico");
        }
        if (!nameHasBrand(name, row.brand)) {
          name = `${String(row.brand).trim()} ${name}`.replace(/\s+/g, " ").trim();
          branded += 1;
          if (brandExamples.length < 8) brandExamples.push({ upc: row.upc, from: original, to: name });
        }
      }
      const withFlavor = applyTranslations(name);
      if (withFlavor !== name) {
        translated += 1;
        if (flavorExamples.length < 8) flavorExamples.push({ upc: row.upc, from: name, to: withFlavor });
        name = withFlavor;
      }
      if (name !== original) {
        nameBatch.push({ id: row.id, item_name: name, name_normalized: normalizeName(name) });
      }
    }
    await flushNames(nameBatch);

    const afterNames = await loadTarget();
    const taken = new Set(afterNames.map((row) => `${brandFamily(row.brand)}::${fold(row.item_name)}`));
    const groups = new Map();
    for (const row of afterNames) {
      const key = `${brandFamily(row.brand)}::${fold(row.item_name)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    const dedupeBatch = [];
    const dedupeExamples = [];
    let deduped = 0;
    for (const [key, group] of groups) {
      if (group.length < 2) continue;
      const sizeCounts = new Map();
      for (const row of group) {
        const size = String(row.size || "").trim();
        if (size && looksLikeVolume(size)) sizeCounts.set(size, (sizeCounts.get(size) || 0) + 1);
      }
      for (const row of group) {
        const size = String(row.size || "").trim();
        const uniqueSize = size && looksLikeVolume(size) && sizeCounts.get(size) === 1;
        const name = String(row.item_name || "").trim();
        let suffix = uniqueSize ? size : row.upc;
        let next = fold(name).endsWith(fold(suffix)) ? name : `${name} ${suffix}`.replace(/\s+/g, " ").trim();
        const nextKey = `${brandFamily(row.brand)}::${fold(next)}`;
        if (nextKey !== key && taken.has(nextKey)) {
          suffix = row.upc;
          next = fold(name).endsWith(fold(suffix)) ? name : `${name} ${suffix}`.replace(/\s+/g, " ").trim();
        }
        if (next === name) continue;
        taken.delete(key);
        taken.add(`${brandFamily(row.brand)}::${fold(next)}`);
        dedupeBatch.push({ id: row.id, item_name: next, name_normalized: normalizeName(next) });
        deduped += 1;
        if (dedupeExamples.length < 8) dedupeExamples.push({ upc: row.upc, from: name, to: next });
      }
    }
    await flushNames(dedupeBatch);

    const pass2 = await loadTarget();
    const leftover = new Map();
    for (const row of pass2) {
      const key = `${brandFamily(row.brand)}::${fold(row.item_name)}`;
      if (!leftover.has(key)) leftover.set(key, []);
      leftover.get(key).push(row);
    }
    const upcBatch = [];
    for (const [, group] of leftover) {
      if (group.length < 2) continue;
      for (const row of group) {
        const name = String(row.item_name || "").trim();
        if (fold(name).endsWith(fold(row.upc))) continue;
        const next = `${name} ${row.upc}`.replace(/\s+/g, " ").trim();
        upcBatch.push({ id: row.id, item_name: next, name_normalized: normalizeName(next) });
        deduped += 1;
      }
    }
    await flushNames(upcBatch);
    await query("COMMIT");

    await cacheDel(UPC_CACHE_KEY);
    invalidateProductCache();

    const afterRows = await loadTarget();
    const leftoverDupes = [];
    const afterGroups = new Map();
    for (const row of afterRows) {
      const key = `${brandFamily(row.brand)}::${fold(row.item_name)}`;
      if (!afterGroups.has(key)) afterGroups.set(key, []);
      afterGroups.get(key).push(row);
    }
    for (const [key, group] of afterGroups) {
      if (group.length > 1) leftoverDupes.push({ key, count: group.length, upcs: group.map((r) => r.upc) });
    }

    const report = {
      generated_at: generatedAt,
      note: "Did not invent pack sizes. 454 audit MISSING_SIZE rows had no oz/ml/L token in item_name; only rows with a real volume were filled.",
      before,
      updates: {
        sizes_filled: sizesFilled,
        brands_prefixed: branded,
        flavors_aliased: translated,
        duplicates_disambiguated: deduped,
      },
      after: {
        rows: afterRows.length,
        missing_size: afterRows.filter((r) => emptySize(r) && !String(r.pack_size || "").trim()).length,
        brand_missing: afterRows.filter((r) => r.brand && !nameHasBrand(r.item_name, r.brand)).length,
        leftover_duplicate_names: leftoverDupes.length,
      },
      examples: {
        sizes: sizeExamples,
        brands: brandExamples,
        flavors: flavorExamples,
        dedupes: dedupeExamples,
      },
    };

    const jsonPath = path.join(OUT_DIR, "mexican-catalog-fix.json");
    const txtPath = path.join(OUT_DIR, "mexican-catalog-fix.txt");
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
    fs.writeFileSync(
      txtPath,
      [
        "MEXICAN CATALOG BULK FIX",
        `generated_at: ${generatedAt}`,
        "",
        report.note,
        "",
        `Target rows: ${before.rows}`,
        `Sizes filled: ${sizesFilled} (extract from item_name / pack_size / description only)`,
        `Brand prefixed: ${branded}`,
        `Spanish flavor aliases: ${translated}`,
        `Duplicate names disambiguated: ${deduped}`,
        `Leftover duplicate names: ${leftoverDupes.length}`,
        `Still missing size (no volume in name): ${report.after.missing_size}`,
        `Still missing brand in name: ${report.after.brand_missing}`,
        "",
        "Size examples:",
        ...(sizeExamples.length ? sizeExamples.map((e) => `  ${e.upc} ${e.item_name} -> ${e.size}`) : ["  none (names had no volume token)"]),
        "",
        "Brand examples:",
        ...brandExamples.map((e) => `  ${e.upc}: ${e.from} -> ${e.to}`),
        "",
        "Flavor examples:",
        ...flavorExamples.map((e) => `  ${e.upc}: ${e.from} -> ${e.to}`),
        "",
        "Dedupe examples:",
        ...dedupeExamples.map((e) => `  ${e.upc}: ${e.from} -> ${e.to}`),
        "",
      ].join("\n")
    );

    console.log(JSON.stringify(report.updates, null, 2));
    console.log(`Wrote ${jsonPath}`);
    console.log(`Wrote ${txtPath}`);
  } catch (err) {
    await query("ROLLBACK");
    throw err;
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
