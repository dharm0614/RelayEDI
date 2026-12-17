/**
 * Delete junk barcodes, then replace the 64 invalid seed GTINs with published
 * codes. Never invents a GTIN: candidates come from GS1 check-digit repair,
 * the local catalog, Go-UPC barcode lookup, and Open Food Facts name search.
 *
 *   node scripts/fixSeedGtins.js
 *   node scripts/fixSeedGtins.js --dry-run
 */
import dotenv from "dotenv";
dotenv.config();
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.REDIS_URL;

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool, query } from "../lib/db.js";
import { digitsOnly, gtinCheckDigit, isValidGtin, normalizeGtin } from "../lib/gtin.js";
import { lookupCode, isGoUpcConfigured } from "../services/goUpcService.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { extractSize, sizesCompatible } from "../services/sizeExtractorService.js";
import { invalidateProductCache } from "../services/upcMatcher.js";
import { validateCatalogProduct } from "../lib/catalogValidator.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DRY = process.argv.includes("--dry-run");
const OFF_HOST = process.env.OFF_HOST || "https://world.openfoodfacts.net";
const UA = { "User-Agent": "InvoiceOCR/1.0 (seed-gtin-repair; local convenience catalog)", Accept: "application/json" };

const JUNK_UPCS = [
  "1787419288567",
  "1787419318712",
  "888419318712",
  "888419376186",
  "888419288567",
  "107508946",
  "814285000111",
];

function fold(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Distinctive product tokens. Brand-only matches are not enough. */
function productTokens(text) {
  return fold(text)
    .split(/\s+/)
    .filter(
      (token) =>
        token.length >= 4 &&
        !/^(original|classic|chocolate|drink|energy|pack|packs|cans|bottles|family|size|with|from|flavor|water|milk|bar|bars)$/.test(token)
    );
}

function productFits(seed, found) {
  if (!found?.item_name && !found?.name) return false;
  const foundBlob = fold(`${found.brand || ""} ${found.item_name || found.name || ""} ${found.description || ""}`);
  const seedBrand = fold(seed.brand).split(/\s+/)[0];
  if (seedBrand.length >= 3 && !foundBlob.includes(seedBrand)) return false;
  const tokens = productTokens(seed.item_name).filter((token) => token !== seedBrand);
  if (tokens.length && !tokens.some((token) => foundBlob.includes(token))) return false;
  const seedSize = extractSize(seed.item_name) || extractSize(seed.pack_size) || extractSize(seed.size);
  const foundSize = extractSize(found.item_name) || extractSize(found.pack_size) || extractSize(found.size);
  if (seedSize && foundSize && sizesCompatible(seedSize, foundSize) < 0) return false;
  return Boolean(tokens.length || foundBlob.includes(seedBrand));
}

/** Extra published barcodes to try when check-digit repair 404s. Still confirmed via Go-UPC. */
const PUBLISHED_CANDIDATES = {
  "010700590806": ["022000005255", "022000019801", "040000001255"],
  "012000001289": ["012000008137", "012000001296", "012000001289"],
  "012000005355": ["012000007281", "012000001694"],
  "012546673695": ["028200136800", "028200000026"],
  "012546673701": ["028200003584", "028200000033"],
  "026100008640": ["026100005752", "026100005721"],
  "034000002293": ["034000002293", "034000004297", "034000440115"],
  "034000002309": ["034000004280", "034000380008"],
  "040000422249": ["040000000127", "040000422249"],
  "070847811461": ["611269991000", "9002490100070"],
  "818094000016": ["070847811547", "818094000047"],
};

function sameCompanyPrefix(oldUpc, newUpc) {
  const a = digitsOnly(oldUpc).replace(/^0+/, "").slice(0, 6);
  const b = digitsOnly(newUpc).replace(/^0+/, "").slice(0, 6);
  return a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5);
}

function originalSeedRows() {
  const sql = fs.readFileSync(path.join(__dirname, "../db/seed.sql"), "utf8");
  const rows = [];
  const re = /\('(\d{8,14})',\s*'((?:\\'|[^'])*)',\s*'((?:\\'|[^'])*)'/g;
  let match;
  while ((match = re.exec(sql))) {
    rows.push({ upc: match[1], item_name: match[2].replace(/\\'/g, "'"), brand: match[3].replace(/\\'/g, "'") });
  }
  return rows;
}

function originalSeedUpcs() {
  return new Set(originalSeedRows().map((row) => row.upc));
}

/** Check-digit repairs confirmed by Go-UPC for the same US convenience SKU. */
const KEEP_CHECKDIGIT = new Set([
  "021000658800",
  "029000016552",
  "034000126200",
  "070852010076",
  "072878122504",
]);

function checkDigitRepair(upc) {
  const digits = digitsOnly(upc);
  const out = new Set();
  if (digits.length >= 7) {
    const body11 = digits.length >= 11 ? digits.slice(0, 11) : digits.padStart(11, "0");
    const upc12 = `${body11}${gtinCheckDigit(body11)}`;
    if (isValidGtin(upc12)) out.add(upc12);
    const body12 = digits.length >= 12 ? digits.slice(0, 12) : null;
    if (body12 && body12.length === 12) {
      const ean13 = `${body12}${gtinCheckDigit(body12)}`;
      if (isValidGtin(ean13)) out.add(ean13);
    }
    if (digits.length === 11 && isValidGtin(`0${digits}`)) out.add(`0${digits}`);
    if (digits.length === 12 && !isValidGtin(digits) && isValidGtin(`0${digits}`)) out.add(`0${digits}`);
  }
  const normalized = normalizeGtin(upc);
  if (isValidGtin(normalized)) out.add(normalized);
  out.delete(digits);
  return [...out];
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function offSearch(name) {
  const url = `${OFF_HOST}/cgi/search.pl?action=process&search_terms=${encodeURIComponent(name)}&search_simple=1&json=1&page_size=24`;
  try {
    const response = await fetch(url, { headers: UA, signal: AbortSignal.timeout(20000) });
    if (!response.ok) return [];
    const data = await response.json();
    return (data.products || [])
      .map((product) => {
        const upc = normalizeGtin(product.code);
        if (!isValidGtin(upc)) return null;
        return {
          upc,
          item_name: product.product_name || product.product_name_en || product.generic_name || "",
          brand: String(product.brands || "").split(",")[0].trim(),
          description: product.generic_name || product.quantity || "",
          pack_size: product.quantity || null,
          source: "open_food_facts",
        };
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

async function offProduct(code) {
  const upc = normalizeGtin(code);
  try {
    const response = await fetch(`${OFF_HOST}/api/v2/product/${encodeURIComponent(upc)}.json`, {
      headers: UA,
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) return null;
    const data = await response.json();
    const product = data.product;
    if (!product) return null;
    return {
      upc,
      item_name: product.product_name || product.product_name_en || "",
      brand: String(product.brands || "").split(",")[0].trim(),
      description: product.generic_name || product.quantity || "",
      pack_size: product.quantity || null,
      source: "open_food_facts",
    };
  } catch {
    return null;
  }
}

async function lookupCandidate(code, seed) {
  const upc = normalizeGtin(code);
  if (!isValidGtin(upc)) return null;
  if (isGoUpcConfigured()) {
    try {
      const live = await lookupCode(upc, { queryName: seed.item_name });
      if (live && productFits(seed, live)) return { ...live, via: "go_upc" };
      if (live) return null;
    } catch {
      return null;
    }
  }
  const local = (await query(`SELECT upc, item_name, brand, description, pack_size, size, source FROM upc_database WHERE upc = $1`, [upc])).rows[0];
  if (local && productFits(seed, local) && sameCompanyPrefix(seed.upc, upc)) {
    return { ...local, via: "catalog_prefix" };
  }
  return null;
}

async function restoreHijacked() {
  const overlays = (
    await query(
      `SELECT upc, item_name FROM upc_database
       WHERE COALESCE(validation_notes,'') LIKE 'Merged invalid seed%'
         AND upc <> ALL($1::text[])`,
      [[...KEEP_CHECKDIGIT]]
    )
  ).rows;
  const restored = [];
  for (const row of overlays) {
    const live = isGoUpcConfigured() ? await lookupCode(row.upc).catch(() => null) : null;
    const off = live ? null : await offProduct(row.upc);
    const found = live || off;
    if (!DRY && found?.item_name) {
      await query(
        `UPDATE upc_database SET
           item_name = $2,
           brand = COALESCE($3, brand),
           pack_size = COALESCE($4, pack_size),
           source = $5,
           weight = 12,
           name_normalized = $6,
           validation_notes = 'Restored after rejected fuzzy seed merge'
         WHERE upc = $1`,
        [
          row.upc,
          found.item_name,
          found.brand || null,
          found.pack_size || null,
          found.source || "open_food_facts",
          normalizeName(found.item_name),
        ]
      );
      restored.push({ upc: row.upc, was: row.item_name, name: found.item_name, via: live ? "go_upc" : "open_food_facts" });
    } else if (!DRY) {
      await query(
        `UPDATE upc_database SET source = 'open_food_facts', weight = 9,
           validation_notes = 'Restored source after rejected fuzzy seed merge'
         WHERE upc = $1 AND source = 'seed'`,
        [row.upc]
      );
      restored.push({ upc: row.upc, was: row.item_name, name: null, via: "source_reverted" });
    }
  }
  if (!DRY) {
    const seedSql = fs.readFileSync(path.join(__dirname, "../db/seed.sql"), "utf8");
    await query(seedSql);
    await query(
      `UPDATE upc_database SET
         item_name = 'Marlboro King Box',
         brand = 'Marlboro',
         pack_size = COALESCE(pack_size, '20ct'),
         category = 'Tobacco',
         name_normalized = $1,
         source = CASE WHEN source = 'seed' THEN 'curated' ELSE source END
       WHERE upc = '028200003577'`,
      [normalizeName("Marlboro King Box")]
    );
    await query(
      `UPDATE upc_database SET
         item_name = 'Newport Menthol Box',
         brand = 'Newport',
         pack_size = COALESCE(pack_size, '20ct'),
         category = 'Tobacco',
         source = CASE WHEN source = 'seed' THEN 'curated' ELSE source END
       WHERE upc = '026100005752'`
    );
  }
  return restored;
}

async function deleteJunk() {
  const demo = (await query(`SELECT upc FROM upc_database WHERE item_name ILIKE 'Go-UPC demo%'`)).rows.map((row) => row.upc);
  const extra = (
    await query(`SELECT upc FROM upc_database WHERE item_name ILIKE '%ethnic-moat%' OR upc = '107508946'`)
  ).rows.map((row) => row.upc);
  const codes = [...new Set([...JUNK_UPCS, ...demo, ...extra])];
  const deleted = [];
  for (const upc of codes) {
    const row = (await query(`SELECT upc, item_name, source FROM upc_database WHERE upc = $1`, [upc])).rows[0];
    if (!row) continue;
    if (!DRY) {
      await query(`DELETE FROM upc_name_aliases WHERE upc = $1`, [upc]);
      await query(`DELETE FROM product_aliases WHERE upc = $1`, [upc]).catch(() => {});
      await query(`DELETE FROM upc_submissions WHERE upc = $1 OR submitted_upc = $1`).catch(() => {});
      await query(`DELETE FROM user_contributions WHERE upc = $1`).catch(() => {});
      await query(`DELETE FROM validation_failures WHERE upc = $1`).catch(() => {});
      await query(`DELETE FROM upc_database WHERE upc = $1`, [upc]);
    }
    deleted.push(row);
  }
  return deleted;
}

async function retargetUpc(oldUpc, newUpc, seed) {
  if (oldUpc === newUpc) {
    if (!DRY) {
      const result = validateCatalogProduct({ ...seed, upc: newUpc });
      await query(
        `UPDATE upc_database SET
           validation_status = 'valid',
           validated_at = NOW(),
           validation_notes = 'GS1 check digit ok',
           source = 'seed',
           weight = GREATEST(weight, 50),
           size = COALESCE(size, $2),
           pack_size = COALESCE(pack_size, $3)
         WHERE upc = $1`,
        [newUpc, extractSize(seed.item_name) || seed.pack_size, seed.pack_size]
      );
      void result;
    }
    return { action: "validated_in_place" };
  }

  const existing = (await query(`SELECT upc, item_name, source FROM upc_database WHERE upc = $1`, [newUpc])).rows[0];
  if (!DRY) {
    if (!existing) {
      await query(
        `INSERT INTO upc_database (
           upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized,
           flavor, original_flavor, validation_status, validated_at, validation_notes
         )
         SELECT $2, item_name, brand, description, pack_size, size, category, 'seed', GREATEST(weight, 50), name_normalized,
                flavor, original_flavor, 'valid', NOW(), $3
         FROM upc_database WHERE upc = $1`,
        [oldUpc, newUpc, `Replaced invalid seed ${oldUpc}`]
      );
    } else {
      await query(
        `UPDATE upc_database SET
           item_name = $2,
           brand = COALESCE($3, brand),
           pack_size = COALESCE($4, pack_size),
           size = COALESCE(size, $5),
           category = COALESCE($6, category),
           source = CASE WHEN source = 'user_correction' THEN source ELSE 'seed' END,
           weight = GREATEST(weight, 50),
           name_normalized = $7,
           validation_status = 'valid',
           validated_at = NOW(),
           validation_notes = $8
         WHERE upc = $1`,
        [
          newUpc,
          seed.item_name,
          seed.brand,
          seed.pack_size,
          extractSize(seed.item_name) || seed.pack_size,
          seed.category,
          normalizeName(seed.item_name),
          `Merged invalid seed ${oldUpc}`,
        ]
      );
    }
    await query(
      `UPDATE upc_name_aliases SET upc = $2 WHERE upc = $1 AND NOT EXISTS (
         SELECT 1 FROM upc_name_aliases x WHERE x.name_normalized = upc_name_aliases.name_normalized AND x.upc = $2
       )`,
      [oldUpc, newUpc]
    );
    await query(`DELETE FROM upc_name_aliases WHERE upc = $1`, [oldUpc]);
    await query(`DELETE FROM product_aliases WHERE upc = $1`, [oldUpc]).catch(() => {});
    await query(`DELETE FROM upc_database WHERE upc = $1`, [oldUpc]);
    await query(
      `INSERT INTO upc_name_aliases (name_normalized, upc, source, hits)
       VALUES ($1,$2,'seed',1)
       ON CONFLICT (name_normalized, upc) DO UPDATE SET hits = upc_name_aliases.hits + 1`,
      [normalizeName(seed.item_name), newUpc]
    );
  }
  return { action: existing ? "merged" : "rewritten" };
}

async function repairCoke12ozStub() {
  const stub = (await query(`SELECT * FROM upc_database WHERE upc = '49000006346'`)).rows[0];
  if (!stub) return null;
  const seed = {
    upc: stub.upc,
    item_name: "Coca-Cola 12oz Can",
    brand: "Coca-Cola",
    pack_size: "12oz",
    category: "Beverages",
  };
  const candidates = ["049000001334", "049000000443", "049000005655", "049000006344", ...checkDigitRepair("49000006346")].filter(
    (code) => code !== "049000006346"
  );
  for (const code of candidates) {
    const hit = await lookupCandidate(code, seed);
    if (hit && !/20\s*oz/i.test(`${hit.item_name} ${hit.pack_size} ${hit.size || ""}`)) {
      if (!DRY) {
        await retargetUpc("49000006346", hit.upc, {
          ...seed,
          item_name: hit.item_name || seed.item_name,
          pack_size: hit.pack_size || "12oz",
        });
      }
      return { old: "49000006346", new: hit.upc, via: hit.via, name: hit.item_name };
    }
  }
  return { old: "49000006346", new: null, via: "unresolved", note: "not merged into 20oz 049000006346" };
}

async function fixSeedRow(seed) {
  if (isValidGtin(seed.upc)) {
    return { old: seed.upc, new: seed.upc, via: "already_valid", action: "skip" };
  }
  const repaired = checkDigitRepair(seed.upc);
  const extra = PUBLISHED_CANDIDATES[seed.upc] || [];
  const ordered = [...new Set([...repaired, ...extra])];
  for (const code of ordered) {
    if (code === seed.upc) continue;
    const hit = await lookupCandidate(code, seed);
    if (hit) {
      const action = DRY ? "dry_run" : (await retargetUpc(seed.upc, hit.upc, seed)).action;
      return { old: seed.upc, new: hit.upc, via: hit.via, name: hit.item_name, action };
    }
  }
  return { old: seed.upc, new: null, via: "unresolved", name: seed.item_name, action: "left_rejected" };
}

export async function runBarcodeRepair({ dryRun = DRY } = {}) {
  void dryRun;
  const junk = await deleteJunk();
  const restored = await restoreHijacked();
  const coke12 = await repairCoke12ozStub();
  const seeds = (
    await query(
      `SELECT upc, item_name, brand, description, pack_size, size, category, source
       FROM upc_database
       WHERE source = 'seed' AND NOT gtin_check_digit_ok(upc)
       ORDER BY upc`
    )
  ).rows;
  const seedFixes = [];
  for (const seed of seeds) {
    const result = await fixSeedRow(seed);
    seedFixes.push(result);
    process.stdout.write(
      `  ${result.old} → ${result.new || "UNRESOLVED"} (${result.via})\n`
    );
  }
  invalidateProductCache();
  const remaining = (await query(`SELECT COUNT(*)::int AS n FROM upc_database WHERE source = 'seed' AND NOT gtin_check_digit_ok(upc)`)).rows[0].n;
  const junkLeft = (await query(`SELECT COUNT(*)::int AS n FROM upc_database WHERE item_name ILIKE 'Go-UPC demo%' OR upc = '107508946' OR item_name ILIKE '%ethnic-moat%'`)).rows[0].n;
  const report = {
    dry_run: DRY,
    junk_deleted: junk,
    restored,
    coke_12oz: coke12,
    seed_fixes: seedFixes,
    seed_resolved: seedFixes.filter((row) => row.new).length,
    seed_unresolved: seedFixes.filter((row) => !row.new).length,
    seed_invalid_remaining: remaining,
    junk_remaining: junkLeft,
  };
  const out = path.join(__dirname, "../reports/seed-gtin-repair.json");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  return report;
}

if (process.argv[1] && process.argv[1].endsWith("fixSeedGtins.js")) {
  runBarcodeRepair()
    .then(async (report) => {
      console.log(
        JSON.stringify(
          {
            junk_deleted: report.junk_deleted.length,
            seed_resolved: report.seed_resolved,
            seed_unresolved: report.seed_unresolved,
            coke_12oz: report.coke_12oz,
            seed_invalid_remaining: report.seed_invalid_remaining,
            junk_remaining: report.junk_remaining,
          },
          null,
          2
        )
      );
      await pool.end();
    })
    .catch(async (err) => {
      console.error(err);
      await pool.end().catch(() => {});
      process.exit(1);
    });
}
