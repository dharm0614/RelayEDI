/**
 * Phase 1: scan upc_database, fix nulls/garbage sizes/flavors, flag bad GTINs,
 * detect duplicates, and self-match the priority catalog.
 *
 *   node scripts/catalogAuditCleanup.js
 *   node scripts/catalogAuditCleanup.js --dry-run
 *   SELF_MATCH_LIMIT=2000 node scripts/catalogAuditCleanup.js
 */
import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool, query } from "../lib/db.js";
import { canonicalFlavor } from "../lib/flavorCanonical.js";
import { validateCatalogProduct } from "../lib/catalogValidator.js";
import {
  applyCatalogFixes,
  catalogHealthCounts,
  logValidationFailure,
  qualityScore,
  seedFlavorAliases,
  upsertFlavorAlias,
} from "../services/catalogValidationService.js";
import { invalidateProductCache, matchInvoiceItems } from "../services/upcMatcher.js";
import { replaceProductAliases } from "../services/productAliasService.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DRY = process.argv.includes("--dry-run");
const SELF_MATCH_LIMIT = Number(process.env.SELF_MATCH_LIMIT || 400);
const FAILURE_SAMPLE = Number(process.env.VALIDATION_FAILURE_SAMPLE || 200);

function argFlag(name) {
  return process.argv.includes(`--${name}`);
}

async function recordJob(name, result) {
  await query(
    `INSERT INTO catalog_jobs (name, last_run_at, result)
     VALUES ($1, NOW(), $2::jsonb)
     ON CONFLICT (name) DO UPDATE SET last_run_at = NOW(), result = EXCLUDED.result`,
    [name, JSON.stringify(result)]
  );
}

async function sampleFailures(type, rows, messageFn) {
  let n = 0;
  for (const row of rows) {
    if (n >= FAILURE_SAMPLE) break;
    await logValidationFailure({
      upc: row.upc,
      itemName: row.item_name,
      source: row.source,
      failureType: type,
      fieldName: row.field || "size",
      rawValue: row.raw || row.size,
      message: messageFn(row),
      severity: "error",
      payload: { dry_run: DRY },
    });
    n += 1;
  }
  return n;
}

const FLAVOR_SQL_UPDATES = [
  ["strawberry_banana", String.raw`item_name ~* '(fresa.?banana|strawberry.?banana|fresabanan)'`],
  ["coconut_pineapple", String.raw`item_name ~* '(coco.?pina|coconut.?pineapple|pina.?coco)'`],
  ["strawberry", String.raw`item_name ~* '\y(fresa|fraise|strawberry)\y'`],
  ["pineapple", String.raw`item_name ~* '\y(pina|pinada|pineapple|ananas)\y'`],
  ["coconut", String.raw`item_name ~* '\y(coco|coconut|kokos)\y'`],
  ["peach", String.raw`item_name ~* '\y(durazno|peach|peche)\y'`],
  ["mango", String.raw`item_name ~* '\y(mango|mangada)\y'`],
  ["lemon", String.raw`item_name ~* '\y(limon|lemon)\y'`],
  ["lime", String.raw`item_name ~* '\y(lima|lime|limoncito)\y'`],
  ["grapefruit", String.raw`item_name ~* '\y(toronja|grapefruit)\y'`],
  ["orange", String.raw`item_name ~* '\y(naranja|naranjada|orange)\y'`],
  ["banana", String.raw`item_name ~* '\y(platano|banana|banane)\y'`],
  ["pomegranate", String.raw`item_name ~* '\y(granada|pomegranate)\y'`],
  ["mandarin", String.raw`item_name ~* '\y(mandarina|mandarin)\y'`],
  ["tamarind", String.raw`item_name ~* '\y(tamarindo|tamarind)\y'`],
  ["blueberry", String.raw`item_name ~* '\y(mora|blueberry)\y'`],
  ["cherry", String.raw`item_name ~* '\y(cereza|cherry)\y'`],
  ["apple", String.raw`item_name ~* '\y(manzana|apple)\y'`],
  ["cola", String.raw`item_name ~* '\y(cola)\y'`],
  ["original", String.raw`item_name ~* '\y(original|clasico|classic|natural)\y'`],
  ["tutti_frutti", String.raw`item_name ~* 'tutti\s*frutti'`],
  ["mineral", String.raw`item_name ~* '\y(mineral|mineragua)\y'`],
  ["botanero", String.raw`item_name ~* '\ybotanero\y'`],
];

export async function runCatalogAuditCleanup({ dryRun = DRY, selfMatchLimit = SELF_MATCH_LIMIT } = {}) {
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  delete process.env.REDIS_URL;
  const started = Date.now();
  const before = await catalogHealthCounts();
  const stats = {
    scanned: before.total,
    null_fields_fixed: 0,
    null_fields_rejected: 0,
    garbage_fixed: 0,
    garbage_rejected: 0,
    flavors_mapped: 0,
    barcodes_invalid: 0,
    duplicates_flagged: 0,
    duplicates_merged: 0,
    self_match_scanned: 0,
    self_match_failed: 0,
    self_match_fixed: 0,
  };

  await seedFlavorAliases();

  const invalid = (
    await query(
      `SELECT upc, left(item_name,120) AS item_name, source
       FROM upc_database
       WHERE NOT gtin_check_digit_ok(upc)
       LIMIT 5000`
    )
  ).rows;
  stats.barcodes_invalid = (
    await query(`SELECT COUNT(*)::int AS n FROM upc_database WHERE NOT gtin_check_digit_ok(upc)`)
  ).rows[0].n;
  if (!dryRun && stats.barcodes_invalid) {
    await query(
      `UPDATE upc_database
       SET validation_status = 'rejected',
           validated_at = NOW(),
           validation_notes = 'Invalid GS1 check digit'
       WHERE NOT gtin_check_digit_ok(upc)
         AND COALESCE(validation_status, '') IS DISTINCT FROM 'valid'`
    );
  }
  await sampleFailures("invalid_barcode", invalid, (row) => `GTIN ${row.upc} fails the GS1 check digit.`);

  const nullBrands = (
    await query(
      `SELECT upc, item_name, brand, size, pack_size, description, source, flavor, original_flavor
       FROM upc_database
       WHERE brand IS NULL OR btrim(brand) = ''`
    )
  ).rows;
  for (const row of nullBrands) {
    const result = validateCatalogProduct(row);
    if (result.normalized.brand) {
      stats.null_fields_fixed += 1;
      if (!dryRun) await applyCatalogFixes(row.upc, result, { notes: "Filled missing brand" });
    } else {
      stats.null_fields_rejected += 1;
      await logValidationFailure({
        upc: row.upc,
        itemName: row.item_name,
        source: row.source,
        failureType: "null_field",
        fieldName: "brand",
        rawValue: row.brand,
        message: "Brand is missing and could not be filled from the product name.",
      });
    }
  }

  if (!dryRun) {
    await query(`
      UPDATE upc_database SET
        size_value = parsed.amount,
        size_unit = CASE
          WHEN lower(size) ~ 'fl\\.?\\s*oz|\\boz\\b' THEN 'oz'
          WHEN lower(size) ~ 'ml' THEN 'ml'
          WHEN lower(size) ~ '(^|[0-9])l\\b' THEN 'L'
          WHEN lower(size) ~ 'kg' THEN 'kg'
          WHEN lower(size) ~ '\\bg\\b' THEN 'g'
          WHEN lower(size) ~ 'lbs|pound' THEN 'lbs'
          WHEN lower(size) ~ '\\bct\\b|pzas|count' THEN 'ct'
          ELSE size_unit
        END
      FROM (
        SELECT upc,
          substring(lower(regexp_replace(size, '\\s+', '', 'g')) from '^([0-9]{1,7}(?:\\.[0-9]+)?)')::numeric AS amount
        FROM upc_database
        WHERE size_value IS NULL
          AND size ~ '^[0-9]{1,7}([.][0-9]+)?'
          AND size !~* 'cups'
      ) parsed
      WHERE upc_database.upc = parsed.upc
        AND parsed.amount > 0
    `);
  }

  const KNOWN_CUPS_PACKS = {
    "896650001487": { size: "16.9oz", size_value: 16.9, size_unit: "oz" },
  };
  if (!dryRun) {
    for (const [upc, pack] of Object.entries(KNOWN_CUPS_PACKS)) {
      const updated = await query(
        `UPDATE upc_database
         SET size = $2, size_value = $3, size_unit = $4,
             validation_status = 'warning', validated_at = NOW(),
             validation_notes = 'Replaced serving-size cups with verified pack size'
         WHERE upc = $1
           AND (size ~* 'cups' OR size IS NULL OR validation_notes = 'Garbage size rejected')`,
        [upc, pack.size, pack.size_value, pack.size_unit]
      );
      stats.garbage_fixed += updated.rowCount || 0;
    }
  }

  const garbage = (
    await query(
      `SELECT upc, item_name, brand, size, pack_size, description, source, flavor, original_flavor
       FROM upc_database
       WHERE size ~* 'cups|grande|jumbo|peque|chico|pequeno'
          OR (size IS NOT NULL AND btrim(size) <> '' AND size !~ '[0-9]')
          OR (size ~ '^[0-9]+(\\.[0-9]+)?$' AND size !~* 'ml|oz|g|l|ct|kg')
       LIMIT 80000`
    )
  ).rows;
  const rejectCups = [];
  const rejectNotes = new Map();
  for (const row of garbage) {
    const result = validateCatalogProduct(row);
    if (["filled_from_name", "filled_from_pack_size", "converted_cups", "mapped_named_size"].includes(result.size_action)) {
      stats.garbage_fixed += 1;
      if (!dryRun) {
        await query(
          `UPDATE upc_database
           SET size = $2, size_value = $3, size_unit = $4,
               validation_status = $5, validated_at = NOW(),
               validation_notes = $6
           WHERE upc = $1`,
          [
            row.upc,
            result.normalized.size,
            result.normalized.size_value,
            result.normalized.size_unit,
            result.validation_status,
            `Size ${result.size_action}`,
          ]
        );
      }
    } else if (result.size_action?.startsWith("rejected") || !result.normalized.size) {
      if (KNOWN_CUPS_PACKS[row.upc]) continue;
      stats.garbage_rejected += 1;
      rejectCups.push(row.upc);
      if (!rejectNotes.has(result.errors[0]?.message)) {
        rejectNotes.set(result.errors[0]?.message || "Garbage size rejected", row.upc);
      }
    }
  }
  if (!dryRun && rejectCups.length) {
    for (let i = 0; i < rejectCups.length; i += 500) {
      const chunk = rejectCups.slice(i, i + 500);
      await query(
        `UPDATE upc_database
         SET size = NULL, size_value = NULL, size_unit = NULL,
             validation_status = 'review', validated_at = NOW(),
             validation_notes = 'Garbage size rejected'
         WHERE upc = ANY($1::text[])`,
        [chunk]
      );
    }
  }
  await sampleFailures("garbage_size", garbage.filter((row) => /cups/i.test(row.size || "")).slice(0, FAILURE_SAMPLE), (row) => `Garbage size "${row.size}" on ${row.upc}.`);

  const aloevineCups = (
    await query(
      `SELECT upc, item_name, brand, size, pack_size, flavor
       FROM upc_database
       WHERE (size ~* 'cups' OR (size IS NULL AND validation_notes = 'Garbage size rejected'))
         AND (lower(COALESCE(brand,'')) ~ 'aloe' OR lower(item_name) ~ 'aloevine|aloe vera')`
    )
  ).rows;
  for (const row of aloevineCups) {
    const known = KNOWN_CUPS_PACKS[row.upc];
    const flavor = canonicalFlavor(row.flavor) || primaryGuess(row.item_name);
    const sibling = known
      ? known
      : (
          await query(
            `SELECT size, size_value, size_unit FROM upc_database
             WHERE upc <> $1
               AND (lower(COALESCE(brand,'')) ~ 'aloe' OR lower(item_name) ~ 'aloevine')
               AND size ~* '16\\.9oz|500ml'
               AND lower(item_name) LIKE $2
             ORDER BY weight DESC NULLS LAST
             LIMIT 1`,
            [row.upc, `%${flavor === "original" ? "aloe" : flavor.replace("_", "%")}%`]
          )
        ).rows[0];
    if (sibling?.size && !dryRun) {
      await query(
        `UPDATE upc_database
         SET size = $2, size_value = $3, size_unit = $4,
             validation_status = 'warning', validated_at = NOW(),
             validation_notes = 'Replaced serving-size cups with verified pack size'
         WHERE upc = $1`,
        [row.upc, sibling.size, sibling.size_value, sibling.size_unit]
      );
      stats.garbage_fixed += 1;
    }
  }

  if (!dryRun) {
    for (const [canonical, where] of FLAVOR_SQL_UPDATES) {
      const updated = await query(
        `UPDATE upc_database SET flavor = $1
         WHERE flavor IS NULL AND ${where}`,
        [canonical]
      );
      stats.flavors_mapped += updated.rowCount || 0;
    }
    await query(`UPDATE upc_database SET flavor = 'original' WHERE flavor IS NULL`);
    const originals = (
      await query(
        `SELECT DISTINCT flavor FROM upc_database WHERE original_flavor IS NULL AND flavor IS NOT NULL LIMIT 80`
      )
    ).rows;
    for (const row of originals) {
      await upsertFlavorAlias(row.flavor, row.flavor, { source: "audit" });
    }
  }

  const dupes = (
    await query(
      `SELECT lower(btrim(brand)) AS brand, lower(COALESCE(flavor,'original')) AS flavor, size,
              array_agg(upc ORDER BY weight DESC NULLS LAST) AS upcs,
              COUNT(*)::int AS n
       FROM upc_database
       WHERE brand IS NOT NULL AND btrim(brand) <> ''
         AND size IS NOT NULL AND btrim(size) <> ''
         AND size !~* 'cups'
         AND (
           source IN ('seed','user_correction','go_upc','go_upc_catalog','curated','invoice_print')
           OR upc LIKE '750%' OR upc LIKE '8966500%' OR upc LIKE '08966500%'
         )
       GROUP BY 1, 2, 3
       HAVING COUNT(*) > 1
       LIMIT 500`
    )
  ).rows;
  stats.duplicates_flagged = dupes.length;
  for (const group of dupes) {
    const keep = group.upcs[0];
    const rest = group.upcs.slice(1);
    await logValidationFailure({
      upc: keep,
      itemName: `${group.brand} ${group.flavor} ${group.size}`,
      failureType: "duplicate",
      fieldName: "identity",
      rawValue: rest.join(","),
      message: `Multiple GTINs claim ${group.brand} ${group.flavor} ${group.size}: keep ${keep}, review ${rest.join(", ")}`,
      payload: { upcs: group.upcs },
    });
    for (const extra of rest) {
      const sources = (
        await query(`SELECT upc, source FROM upc_database WHERE upc = ANY($1::text[])`, [[keep, extra]])
      ).rows;
      const extraSrc = sources.find((row) => row.upc === extra)?.source;
      const keepSrc = sources.find((row) => row.upc === keep)?.source;
      if (extraSrc === "generated" && keepSrc !== "generated" && !dryRun) {
        await query(`DELETE FROM upc_database WHERE upc = $1 AND source = 'generated'`, [extra]);
        stats.duplicates_merged += 1;
      }
    }
  }

  const similar = (
    await query(
      `SELECT a.upc AS a, b.upc AS b, a.item_name AS an, b.item_name AS bn
       FROM upc_database a
       JOIN upc_database b ON a.upc < b.upc
         AND lower(regexp_replace(a.brand, '[^a-z0-9]', '', 'g')) = lower(regexp_replace(b.brand, '[^a-z0-9]', '', 'g'))
         AND a.size IS NOT NULL AND a.size = b.size
         AND length(a.item_name) > 8
       WHERE a.source IN ('seed','curated') AND b.source IN ('seed','curated','open_food_facts')
         AND lower(regexp_replace(a.item_name, '[^a-z0-9]', '', 'g')) = lower(regexp_replace(b.item_name, '[^a-z0-9]', '', 'g'))
       LIMIT 50`
    )
  ).rows;
  for (const row of similar) {
    stats.duplicates_flagged += 1;
    await logValidationFailure({
      upc: row.a,
      itemName: row.an,
      failureType: "duplicate",
      fieldName: "name",
      rawValue: row.b,
      message: `Similar names share a size: ${row.a} (${row.an}) vs ${row.b} (${row.bn})`,
    });
  }

  if (!dryRun) {
    await query(`
      UPDATE upc_database
      SET validation_status = 'valid', validated_at = COALESCE(validated_at, NOW())
      WHERE validation_status IS NULL
        AND gtin_check_digit_ok(upc)
        AND brand IS NOT NULL AND btrim(brand) <> ''
        AND flavor IS NOT NULL
        AND size_value IS NOT NULL
        AND size_unit IS NOT NULL
    `);
    await query(`
      UPDATE upc_database
      SET validation_status = 'review', validated_at = COALESCE(validated_at, NOW()),
          validation_notes = COALESCE(validation_notes, 'Missing numeric pack size')
      WHERE validation_status IS NULL
        AND (size IS NULL OR size_value IS NULL)
        AND gtin_check_digit_ok(upc)
    `);
  }
  const selfRows = (
    await query(
      `SELECT upc, item_name, brand, size, pack_size, flavor, original_flavor, source
       FROM upc_database
       WHERE (
           source IN ('seed','user_correction','go_upc','go_upc_catalog','curated','invoice_print')
           OR upc LIKE '8966500%' OR upc LIKE '08966500%' OR upc LIKE '7501013%'
         )
         AND size ~* '(ml|oz)'
         AND item_name !~* 'ethnic-moat|zztest|fixture'
       ORDER BY weight DESC NULLS LAST
       LIMIT $1`,
      [selfMatchLimit]
    )
  ).rows;
  const selfFailures = [];
  for (const row of selfRows) {
    stats.self_match_scanned += 1;
    const line = [row.item_name, row.flavor && row.flavor !== "original" ? row.flavor : "", row.size || row.pack_size || ""]
      .filter(Boolean)
      .join(" ");
    try {
      const hit = (await matchInvoiceItems([{ item_name: line, size: row.size }], { liveRemote: false }))[0]?.match;
      const matched = String(hit?.upc || "").replace(/^0+/, "");
      const mine = String(row.upc || "").replace(/^0+/, "");
      if (!matched || (matched !== mine && !matched.endsWith(mine) && !mine.endsWith(matched))) {
        stats.self_match_failed += 1;
        selfFailures.push({ upc: row.upc, item_name: row.item_name, matched: hit?.upc || null, line });
        await logValidationFailure({
          upc: row.upc,
          itemName: row.item_name,
          source: row.source,
          failureType: "self_match",
          fieldName: "item_name",
          rawValue: hit?.upc,
          message: `${row.upc} did not match itself (line "${line}" → ${hit?.upc || "none"}).`,
        });
        if (!dryRun) {
          await query(
            `INSERT INTO upc_name_aliases (name_normalized, upc, source, hits)
             VALUES ($1,$2,'self_match', 20)
             ON CONFLICT (name_normalized, upc) DO UPDATE SET hits = GREATEST(upc_name_aliases.hits, 20)`,
            [normalizeName(row.item_name), row.upc]
          );
          await replaceProductAliases(row).catch(() => {});
          stats.self_match_fixed += 1;
        }
      }
    } catch (err) {
      stats.self_match_failed += 1;
      selfFailures.push({ upc: row.upc, item_name: row.item_name, error: err.message });
    }
  }

  const after = await catalogHealthCounts();
  const score = qualityScore(after, {
    self_match_failures: stats.self_match_failed,
    self_match_scanned: stats.self_match_scanned,
  });
  const report = {
    phase: 1,
    dry_run: dryRun,
    duration_ms: Date.now() - started,
    before,
    after,
    stats,
    self_match_failures: selfFailures.slice(0, 40),
    data_quality_score: score,
    confidence_pct: score,
    summary: `${stats.scanned} rows scanned. Nulls fixed ${stats.null_fields_fixed}/rejected ${stats.null_fields_rejected}. Garbage fixed ${stats.garbage_fixed}/rejected ${stats.garbage_rejected}. Invalid barcodes ${stats.barcodes_invalid}. Duplicates flagged ${stats.duplicates_flagged} merged ${stats.duplicates_merged}. Self-match ${stats.self_match_scanned - stats.self_match_failed}/${stats.self_match_scanned}. Quality ${score}%.`,
  };

  if (!dryRun) {
    await query(
      `INSERT INTO catalog_health_snapshots (period, scanned, issues_found, data_quality_score, report)
       VALUES ('audit', $1, $2, $3, $4::jsonb)`,
      [
        stats.scanned,
        stats.garbage_rejected + stats.barcodes_invalid + stats.self_match_failed + stats.null_fields_rejected,
        score,
        JSON.stringify(report),
      ]
    );
    await recordJob("catalog_audit_cleanup", { score, stats, at: new Date().toISOString() });
  }

  const outDir = process.env.UPC_REPORT_DIR || path.join(__dirname, "../reports");
  fs.mkdirSync(outDir, { recursive: true });
  const dest = path.join(outDir, "catalog-audit-cleanup.json");
  fs.writeFileSync(dest, JSON.stringify(report, null, 2));
  report.wrote = dest;
  return report;
}

function primaryGuess(name) {
  const lower = String(name || "").toLowerCase();
  if (/mango/.test(lower)) return "mango";
  if (/pina|pineapple/.test(lower)) return "pineapple";
  if (/granada|pomegranate/.test(lower)) return "pomegranate";
  return "original";
}

if (process.argv[1] && process.argv[1].endsWith("catalogAuditCleanup.js")) {
  runCatalogAuditCleanup({ dryRun: argFlag("dry-run") })
    .then(async (report) => {
      console.log(JSON.stringify({ wrote: report.wrote, summary: report.summary, stats: report.stats, score: report.data_quality_score, before: report.before, after: report.after }, null, 2));
      await pool.end();
    })
    .catch(async (err) => {
      console.error(err);
      await pool.end().catch(() => {});
      process.exit(1);
    });
}
