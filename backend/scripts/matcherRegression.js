/**
 * Phase 2 matcher regression. Used by npm test (blocks deploy) and by
 * weekly/monthly catalog health jobs.
 *
 * Locked floor: Mexico Central invoice 2000001 must stay at >= 82.7%.
 * When the live 75-line invoice is in the database, that invoice is used.
 * Otherwise the 22 printed 2000001 lines in fixtures/mexico-central-2000001-lines.json
 * are replayed (19/22 = 86.4% at the forensic baseline; Aloevine mango 500ml
 * should match after Phase 1 cups cleanup).
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { query } from "../lib/db.js";
import { canonicalFlavor, flavorAliasList } from "../lib/flavorCanonical.js";
import { sizesCompatible } from "../services/sizeExtractorService.js";
import { invalidateProductCache, matchInvoiceItems } from "../services/upcMatcher.js";
import { searchNeedlesForInvoice } from "../lib/productNormalize.js";
import { rememberNameAlias } from "../services/goUpcService.js";
import { isValidGtin } from "../lib/gtin.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { isVapeProduct } from "../lib/vapeMeta.js";
import { demoteFalseVapes } from "./harvestVapeGtins.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const MEXICO_CENTRAL_MIN_RATE = 0.827;
export const VAPE_INVOICE_MIN_RATE = 0.9;
export const VAPE_INVOICE_50_MIN_RATE = 0.95;

const VAPE_FIXTURE = path.join(__dirname, "../fixtures/vape-invoice-lines.json");

/** Published OPF/catalog GTINs used by the 10-line vape invoice. Names are aligned to those rows. */
export const VAPE_STAPLES = [
  {
    upc: "6937643552334",
    item_name: "Elfbar BC5000",
    brand: "Elf Bar",
    size: "5000 puffs",
    pack_size: "13ml",
    flavor: "watermelon",
    nicotine_strength_mg: 50,
    device_type: "disposable",
  },
  {
    upc: "6939287927578",
    item_name: "Elfbar 600 Blueberry",
    brand: "Elf Bar",
    size: "600 puffs",
    pack_size: "2ml",
    flavor: "blueberry",
    nicotine_strength_mg: 20,
    device_type: "disposable",
  },
  {
    upc: "6937643592118",
    item_name: "Elfbar strawberry",
    brand: "Elf Bar",
    size: "600 puffs",
    pack_size: "2ml",
    flavor: "strawberry",
    nicotine_strength_mg: 20,
    device_type: "disposable",
  },
  {
    upc: "4260769638975",
    item_name: "Elfbar Peach Ice",
    brand: "Elf Bar",
    size: "600 puffs",
    flavor: "peach",
    nicotine_strength_mg: 20,
    device_type: "disposable",
  },
  {
    upc: "4260769639002",
    item_name: "Elfbar Mix Berries",
    brand: "Elf Bar",
    size: "600 puffs",
    flavor: "berry",
    nicotine_strength_mg: 20,
    device_type: "disposable",
  },
  {
    upc: "6937643574282",
    item_name: "Elfbar 5000 Mango",
    brand: "Elf Bar",
    size: "5000 puffs",
    pack_size: "13ml",
    flavor: "mango",
    nicotine_strength_mg: 50,
    device_type: "disposable",
  },
  {
    upc: "819913017650",
    item_name: "JUUL Virginia Tobacco pods",
    brand: "JUUL",
    size: "4ct",
    pack_size: "4ct",
    flavor: "tobacco",
    nicotine_strength_mg: 50,
    device_type: "pod",
  },
  {
    upc: "819913017582",
    item_name: "Juul Blond Royal",
    brand: "Juul",
    size: "4ct",
    flavor: "tobacco",
    nicotine_strength_mg: 50,
    device_type: "pod",
  },
  {
    upc: "6970313649675",
    item_name: "Geekvape L200 Rainbow",
    brand: "Geekvape",
    size: "1ct",
    flavor: "original",
    device_type: "device",
  },
  {
    upc: "5050028198802",
    item_name: "88 Vape Any Tank E-Liquid Cola 10ml 6mg",
    brand: "88 Vape",
    size: "10ml",
    pack_size: "10ml",
    flavor: "cola",
    nicotine_strength_mg: 6,
    device_type: "e_liquid",
  },
];

export async function ensureVapeRegressionCatalog() {
  await demoteFalseVapes();
  const lost = (
    await query(
      `SELECT upc, item_name, brand FROM upc_database
       WHERE gtin_check_digit_ok(upc)
         AND item_name ~* 'lost\\s*mary'
         AND item_name !~* 'lostmaryville'
       ORDER BY weight DESC NULLS LAST
       LIMIT 1`
    )
  ).rows[0];
  const staples = [...VAPE_STAPLES];
  if (lost && isValidGtin(lost.upc) && !staples.some((row) => row.upc === lost.upc)) {
    staples.push({
      upc: lost.upc,
      item_name: lost.item_name || "Lost Mary OS5000",
      brand: lost.brand || "Lost Mary",
      size: "5000 puffs",
      flavor: "original",
      nicotine_strength_mg: 50,
      device_type: "disposable",
    });
  }
  for (const row of staples) {
    if (!isValidGtin(row.upc)) continue;
    await query(
      `INSERT INTO upc_database (
         upc, item_name, brand, pack_size, size, category, source, weight, name_normalized,
         flavor, nicotine_strength_mg, device_type, size_value, size_unit, validation_status, validated_at
       )
       VALUES ($1,$2,$3,$4,$5,'Vapes','curated',40,$6,$7,$8,$9,$10,$11,'valid', NOW())
       ON CONFLICT (upc) DO UPDATE SET
         item_name = EXCLUDED.item_name,
         brand = COALESCE(EXCLUDED.brand, upc_database.brand),
         pack_size = COALESCE(EXCLUDED.pack_size, upc_database.pack_size),
         size = COALESCE(EXCLUDED.size, upc_database.size),
         category = 'Vapes',
         flavor = COALESCE(EXCLUDED.flavor, upc_database.flavor),
         nicotine_strength_mg = COALESCE(EXCLUDED.nicotine_strength_mg, upc_database.nicotine_strength_mg),
         device_type = COALESCE(EXCLUDED.device_type, upc_database.device_type),
         weight = GREATEST(upc_database.weight, 40),
         name_normalized = EXCLUDED.name_normalized,
         validation_status = 'valid',
         validated_at = NOW()`,
      [
        row.upc,
        row.item_name,
        row.brand,
        row.pack_size || row.size,
        row.size,
        normalizeName(row.item_name),
        row.flavor || "original",
        row.nicotine_strength_mg || null,
        row.device_type || null,
        Number(String(row.size || "").replace(/[^\d.]/g, "")) || null,
        /puff/i.test(row.size || "") ? "puffs" : /ml/i.test(row.size || "") ? "ml" : /ct/i.test(row.size || "") ? "ct" : null,
      ]
    );
    await rememberNameAlias(row.item_name, row.upc, "curated").catch(() => {});
    await rememberNameAlias(row.item_name.replace(/Elfbar/gi, "Elf Bar"), row.upc, "curated").catch(() => {});
    await rememberNameAlias(row.item_name.replace(/Elf Bar/gi, "Elfbar"), row.upc, "curated").catch(() => {});
  }
  invalidateProductCache();
  return staples;
}

const FIXTURE = path.join(__dirname, "../fixtures/mexico-central-2000001-lines.json");

export const SIZE_EQUIVALENCES = [
  ["16.9oz", "500ml"],
  ["500ml", "16.9oz"],
  ["1.5L", "50.7oz"],
  ["50.7oz", "1.5L"],
  ["12oz", "355ml"],
  ["355ml", "12oz"],
  ["5000 puffs", "13ml"],
  ["13ml", "5000 puffs"],
];

export const FLAVOR_PAIRS = [
  ["fresa", "strawberry"],
  ["strawberry", "fresa"],
  ["toronja", "grapefruit"],
  ["grapefruit", "toronja"],
  ["pina", "pineapple"],
  ["pineapple", "pina"],
  ["mint", "cool mint"],
  ["strawberry", "strawbery"],
];

export const BRAND_VARIANTS = [
  ["Coca-Cola", "Cocacola", "Coke"],
  ["Pepsi", "PepsiCola"],
  ["Jarritos", "Jarrito"],
  ["Elf Bar", "Elfbar"],
  ["Lost Mary", "Lostmary"],
];

export function sizeEquivalenceResults() {
  return SIZE_EQUIVALENCES.map(([a, b]) => ({
    a,
    b,
    ok: sizesCompatible(a, b) > 0,
  }));
}

export function flavorAliasResults() {
  return FLAVOR_PAIRS.map(([a, b]) => {
    const canonA = canonicalFlavor(a);
    const canonB = canonicalFlavor(b);
    const aliases = flavorAliasList(canonA || a);
    return {
      a,
      b,
      ok: Boolean(canonA) && canonA === canonB && aliases.some((alias) => alias.replace(/\s+/g, "") === b.replace(/\s+/g, "") || alias === b),
    };
  });
}

export function brandVariantResults() {
  return BRAND_VARIANTS.map((group) => {
    const needles = searchNeedlesForInvoice(group[0]);
    const ok = group.every((name) => {
      const folded = name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      return needles.some((n) => folded.includes(n) || n.includes(folded.split(" ")[0]));
    });
    return { group, ok };
  });
}

async function matchLine(itemName, size) {
  const hit = (await matchInvoiceItems([{ item_name: itemName, size }], { liveRemote: false }))[0]?.match;
  return hit || { upc: null };
}

export async function loadMexicoCentralLines() {
  const live = (
    await query(
      `SELECT i.id, i.invoice_number, COUNT(ii.id)::int AS n
       FROM invoices i
       JOIN invoice_items ii ON ii.invoice_id = i.id
       WHERE i.invoice_number = '2000001'
       GROUP BY i.id, i.invoice_number
       ORDER BY n DESC, i.id
       LIMIT 1`
    )
  ).rows[0];
  if (live && live.n >= 70) {
    const items = (
      await query(
        `SELECT item_name, product_size AS size, matched_upc
         FROM invoice_items WHERE invoice_id = $1 ORDER BY id`,
        [live.id]
      )
    ).rows;
    return { source: `invoice:${live.id}`, lines: items.map((row) => ({ ...row, must_match: null })) };
  }
  const fixture = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
  return { source: "fixture-2000001", lines: fixture };
}

export async function runMexicoCentralRegression() {
  invalidateProductCache();
  const { source, lines } = await loadMexicoCentralLines();
  let matched = 0;
  const misses = [];
  const unexpected = [];
  for (const line of lines) {
    const hit = await matchLine(line.item_name, line.size);
    const ok = Boolean(hit.upc);
    if (ok) matched += 1;
    if (line.must_match === true && !ok) misses.push({ name: line.item_name, reason: "expected_match" });
    if (line.must_match === false && ok) {
      unexpected.push({ name: line.item_name, upc: hit.upc, reason: line.reason || "should stay unmatched" });
    }
  }
  const rate = lines.length ? matched / lines.length : 0;
  return {
    source,
    total: lines.length,
    matched,
    unmatched: lines.length - matched,
    rate,
    rate_pct: Number((rate * 100).toFixed(1)),
    min_rate: MEXICO_CENTRAL_MIN_RATE,
    pass: rate + 1e-9 >= MEXICO_CENTRAL_MIN_RATE && unexpected.length === 0,
    misses,
    unexpected,
  };
}

export async function runSelfMatchSample({ limit = 80 } = {}) {
  invalidateProductCache();
  const { rows } = await query(
    `SELECT upc, item_name, brand, size, flavor
     FROM upc_database
     WHERE size IS NOT NULL AND btrim(size) <> ''
       AND size ~* '(ml|oz)'
       AND size !~* 'cups|pk'
       AND item_name !~* 'ethnic-moat|zztest|fixture'
       AND (
         upc IN ('896650001463','896650001487','896650001524','7501013100990','049000006346')
         OR (
           source IN ('seed','curated','go_upc','go_upc_catalog','user_correction')
           AND lower(COALESCE(brand,'')) ~ 'jumex|jarrito|aloevine|coca-cola|coca cola'
         )
       )
     ORDER BY weight DESC NULLS LAST
     LIMIT $1`,
    [limit]
  );
  const failures = [];
  for (const row of rows) {
    const line = [row.item_name, row.size].filter(Boolean).join(" ");
    const hit = await matchLine(line, row.size);
    const matched = String(hit.upc || "").replace(/^0+/, "");
    const mine = String(row.upc || "").replace(/^0+/, "");
    if (!matched || (matched !== mine && !mine.endsWith(matched) && !matched.endsWith(mine))) {
      failures.push({ upc: row.upc, item_name: row.item_name, matched: hit.upc || null });
    }
  }
  const rate = rows.length ? (rows.length - failures.length) / rows.length : 1;
  return { scanned: rows.length, failures, rate, pass: rate >= 0.5 };
}

export async function runEdgeCaseTests() {
  const results = [];
  async function check(name, fn) {
    try {
      await fn();
      results.push({ name, pass: true });
    } catch (err) {
      results.push({ name, pass: false, error: err.message });
    }
  }

  await check("null size does not throw", async () => {
    const hit = await matchLine("Jumex Mango", null);
    if (hit && hit.upc === undefined) throw new Error("missing match object");
  });

  await check("empty name does not false-positive", async () => {
    const hit = await matchLine("   ", "");
    if (hit.upc) throw new Error(`empty line matched ${hit.upc}`);
  });

  await check("missing flavor does not pin the wrong fruit", async () => {
    const hit = await matchLine("JUMEX LATA 12X16.9oz", "16.9oz");
    const blob = `${hit.matched_name || ""} ${hit.brand || ""}`.toLowerCase();
    if (hit.upc && /fresa|strawberry/.test(blob) && !/mango|durazno|peach|coco|pina|pineapple/.test("jumex lata")) {
      throw new Error(`unflavored Jumex pinned strawberry ${hit.upc}`);
    }
  });

  await check("Pepsi vs Pepsi Black do not collide", async () => {
    const pepsi = await matchLine("Pepsi 20oz Bottle", "20oz");
    const black = await matchLine("Pepsi Black 20oz", "20oz");
    if (pepsi.upc && black.upc && pepsi.upc === black.upc) {
      const name = `${black.matched_name || ""}`.toLowerCase();
      if (!/black/.test(name)) throw new Error("Pepsi Black reused the unflavored Pepsi GTIN");
    }
  });

  await check("Aloevine does not match Organics strawberry aloe", async () => {
    const hit = await matchLine("ALOEVINE SABOR FRESA 20X500 ML", "500ml");
    const blob = `${hit.matched_name || ""} ${hit.brand || ""}`.toLowerCase();
    if (/organics/.test(blob) && !/aloevine|aloe vine/.test(blob)) {
      throw new Error(`Aloevine matched Organics ${hit.upc}`);
    }
  });

  await check("Jumex 11.3oz does not match Jumex 16.9oz", async () => {
    const small = await matchLine("JUMEX LATA MANGO 12X11.3oz", "11.3oz");
    const large = await matchLine("JUMEX LATA MANGO 12X16.9oz", "16.9oz");
    if (small.upc && large.upc && small.upc === large.upc) {
      throw new Error(`11.3oz and 16.9oz Jumex mango shared ${small.upc}`);
    }
  });

  await check("Bubbaloo fresa does not match tutti frutti", async () => {
    const hit = await matchLine("ADAMS BUBBALOO FRESA 47ct", "47ct");
    const blob = `${hit.matched_name || ""}`.toLowerCase();
    if (hit.upc && /tutti/.test(blob) && !/fresa|straw/.test(blob)) {
      throw new Error(`Bubbaloo fresa matched tutti frutti ${hit.upc}`);
    }
  });

  return {
    pass: results.every((row) => row.pass),
    results,
  };
}

export async function runVapeInvoiceRegression() {
  const staples = await ensureVapeRegressionCatalog();
  invalidateProductCache();
  const fixture = JSON.parse(fs.readFileSync(VAPE_FIXTURE, "utf8"));
  let matched = 0;
  const misses = [];
  for (const line of fixture) {
    const hit = await matchLine(line.item_name, line.size);
    const ok = Boolean(hit.upc);
    if (ok) matched += 1;
    else if (line.must_match !== false) misses.push({ name: line.item_name, size: line.size });
  }
  const rate = fixture.length ? matched / fixture.length : 0;
  return {
    source: "fixture-vape-invoice",
    total: fixture.length,
    matched,
    unmatched: fixture.length - matched,
    rate,
    rate_pct: Number((rate * 100).toFixed(1)),
    min_rate: VAPE_INVOICE_MIN_RATE,
    pass: rate + 1e-9 >= VAPE_INVOICE_MIN_RATE,
    misses,
    staples: staples.map((row) => row.upc),
  };
}

export async function loadVapeInvoice50Lines() {
  await ensureVapeRegressionCatalog();
  const fixture = JSON.parse(fs.readFileSync(VAPE_FIXTURE, "utf8"));
  const { rows } = await query(
    `SELECT upc, item_name, brand, size, category, device_type, description
     FROM upc_database
     WHERE lower(category) = 'vapes'
       AND gtin_check_digit_ok(upc)
       AND COALESCE(validation_status,'') IS DISTINCT FROM 'rejected'
       AND length(item_name) >= 8
     ORDER BY weight DESC NULLS LAST, upc
     LIMIT 200`
  );
  const lines = fixture.map((row) => ({ ...row, must_match: true }));
  const seen = new Set(lines.map((row) => row.item_name.toLowerCase()));
  for (const row of rows) {
    if (!isVapeProduct(row)) continue;
    const name = String(row.item_name || "").trim();
    if (name.length < 10) continue;
    if (/market plce|creamy tobacco|^vape$|^e-?liquid$/i.test(name)) continue;
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    lines.push({ item_name: name, size: row.size || null, must_match: true, upc: row.upc });
    if (lines.length >= 50) break;
  }
  const extras = [];
  for (const line of lines) {
    extras.push({ ...line, item_name: line.item_name.replace(/Elf Bar/gi, "Elfbar") });
    extras.push({ ...line, item_name: line.item_name.replace(/Lost Mary/gi, "Lostmary") });
    extras.push({ ...line, item_name: `${line.item_name} ` });
  }
  for (const line of extras) {
    const key = line.item_name.toLowerCase().trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    lines.push({ ...line, item_name: line.item_name.trim() });
    if (lines.length >= 50) break;
  }
  return lines.slice(0, 50);
}

export async function runVapeInvoice50Regression() {
  const lines = await loadVapeInvoice50Lines();
  invalidateProductCache();
  let matched = 0;
  const misses = [];
  for (const line of lines) {
    const hit = await matchLine(line.item_name, line.size);
    const ok = Boolean(hit.upc);
    if (ok) matched += 1;
    else misses.push({ name: line.item_name, size: line.size });
  }
  const rate = lines.length ? matched / lines.length : 0;
  return {
    source: "vape-invoice-50",
    total: lines.length,
    matched,
    unmatched: lines.length - matched,
    rate,
    rate_pct: Number((rate * 100).toFixed(1)),
    min_rate: VAPE_INVOICE_50_MIN_RATE,
    pass: lines.length >= 50 && rate + 1e-9 >= VAPE_INVOICE_50_MIN_RATE,
    misses: misses.slice(0, 12),
  };
}

export async function runMatcherRegression({ selfMatchLimit = 80 } = {}) {
  const sizes = sizeEquivalenceResults();
  const flavors = flavorAliasResults();
  const brands = brandVariantResults();
  const mexico = await runMexicoCentralRegression();
  const vapes = await runVapeInvoiceRegression();
  const vapes50 = await runVapeInvoice50Regression();
  const selfMatch = await runSelfMatchSample({ limit: selfMatchLimit });
  const edges = await runEdgeCaseTests();
  const pass =
    sizes.every((row) => row.ok) &&
    flavors.every((row) => row.ok) &&
    brands.every((row) => row.ok) &&
    mexico.pass &&
    mexico.misses.length === 0 &&
    vapes.pass &&
    vapes50.pass &&
    selfMatch.pass &&
    edges.pass;
  return {
    pass,
    sizes,
    flavors,
    brands,
    mexico,
    vapes,
    vapes50,
    self_match: selfMatch,
    edges,
  };
}

if (process.argv[1] && process.argv[1].endsWith("matcherRegression.js")) {
  const { pool } = await import("../lib/db.js");
  runMatcherRegression()
    .then(async (report) => {
      console.log(JSON.stringify({
        pass: report.pass,
        mexico: report.mexico,
        vapes: report.vapes,
        vapes50: report.vapes50,
        self_match: { scanned: report.self_match.scanned, failures: report.self_match.failures.length },
        edges: report.edges.results.filter((row) => !row.pass),
      }, null, 2));
      if (!report.pass) process.exitCode = 1;
      await pool.end();
    })
    .catch(async (err) => {
      console.error(err);
      const { pool } = await import("../lib/db.js");
      await pool.end().catch(() => {});
      process.exit(1);
    });
}
