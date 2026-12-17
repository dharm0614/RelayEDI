import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import Fuse from "fuse.js";
import { query, pool } from "../lib/db.js";
import { matchInvoiceItems } from "../services/upcMatcher.js";
import { getMockExtraction } from "../services/claudeVision.js";

const OUT_DIR = path.resolve("/workspace/test-results");

function upcCheckDigitValid(upc) {
  const digits = String(upc || "").replace(/\D/g, "");
  if (digits.length !== 12) return false;
  let sum = 0;
  for (let i = 0; i < 11; i += 1) {
    const n = Number(digits[i]);
    sum += i % 2 === 0 ? n * 3 : n;
  }
  return String((10 - (sum % 10)) % 10) === digits[11];
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const avg = samples.reduce((s, n) => s + n, 0) / (samples.length || 1);
  return {
    avg_ms: Number(avg.toFixed(3)),
    p50_ms: Number(percentile(sorted, 50).toFixed(3)),
    p95_ms: Number(percentile(sorted, 95).toFixed(3)),
    p99_ms: Number(percentile(sorted, 99).toFixed(3)),
    max_ms: Number((sorted.at(-1) || 0).toFixed(3)),
  };
}

function timeMs(fnStart) {
  return Number(process.hrtime.bigint() - fnStart) / 1e6;
}

const INVOICES = [
  {
    id: "mclane-national",
    supplier: "McLane Company",
    note: "Same 10 lines as stored production invoices (Claude mock / live extraction). No invoice_*.jpg files were present in /uploads.",
    items: getMockExtraction().items.map((i) => i.item_name),
  },
  {
    id: "coremark-candy-tobacco",
    supplier: "Core-Mark",
    items: [
      "Snickers Bar",
      "Reese's Peanut Butter Cups",
      "Marlboro Red Box",
      "Newport Menthol Box",
      "Extra Spearmint Gum 15pc",
      "Kit Kat Bar",
      "5-Hour Energy Original",
      "Copenhagen Long Cut",
    ],
  },
  {
    id: "mexican-grocery",
    supplier: "Mexican grocery / Hispanic wholesaler",
    items: [
      "Jarritos Mango 12.5oz",
      "Jarritos Mandarin 12.5oz",
      "Mexican Coca-Cola 355ml glass",
      "Modelo Especial 12pk",
      "Bimbo White Bread",
      "Jumex Mango Nectar 11oz",
      "Takis Fuego 9.9oz",
      "Valentina Hot Sauce 12oz",
      "Goya Black Beans 15oz",
      "Clamato Original 64oz",
      "Chamoy sauce 12oz",
      "Barcel Chipotle peanuts",
    ],
  },
  {
    id: "middle-eastern-ethnic",
    supplier: "Middle Eastern / ethnic distributor",
    items: [
      "Sadaf Tahini 16oz",
      "Cortas Pomegranate Molasses",
      "Ziyad Fava Beans",
      "Al Wadi Halawa",
      "AriZona Green Tea 23oz",
      "Cafe Bustelo espresso",
      "Prime Hydration Blue Raspberry",
      "Olipop Classic Root Beer",
      "Ghost Energy Warhead Sour",
      "Poppi Strawberry Lemon",
    ],
  },
];

const TOP50 = [
  "Coca-Cola Classic 20oz",
  "Diet Coke 20oz",
  "Sprite 20oz",
  "Pepsi 20oz",
  "Mountain Dew 20oz",
  "Gatorade Fruit Punch 28oz",
  "Dasani Water 20oz",
  "Aquafina Water 20oz",
  "Red Bull Energy Drink 8.4oz",
  "Monster Energy Original 16oz",
  "5-Hour Energy Original",
  "Celsius Peach Vibe 12oz",
  "Bang Energy Peach Mango 16oz",
  "Alani Nu Cosmic Stardust 12oz",
  "Lay's Classic Potato Chips",
  "Doritos Nacho Cheese",
  "Cheetos Crunchy",
  "Fritos Original Corn Chips",
  "Takis Fuego",
  "Oreo Cookies Family Size",
  "Ritz Crackers Original",
  "Jack Link's Original Beef Jerky",
  "Slim Jim Original",
  "Snickers Bar",
  "Milky Way Bar",
  "Twix Caramel Cookie Bar",
  "M&M's Peanut",
  "Reese's Peanut Butter Cups",
  "Hershey's Milk Chocolate Bar",
  "Kit Kat Bar",
  "Skittles Original",
  "Starburst Original",
  "Marlboro Red Box",
  "Newport Menthol Box",
  "Bud Light 12pk Cans",
  "White Claw Black Cherry 12pk",
  "Hot Pockets Pepperoni Pizza",
  "Maruchan Chicken Ramen 12pk",
  "Jarritos Mango",
  "Modelo Especial",
  "Bimbo bread",
  "Jumex Mango",
  "Goya beans",
  "Prime Hydration",
  "Olipop",
  "Poppi soda",
  "Ghost Energy",
  "Mexican Coke",
  "Cafe Bustelo",
  "Clamato",
];

const EXTERNAL_CHECKS = [
  {
    upc: "049000006346",
    catalog_name: "Coca-Cola Classic 20oz",
    sources: [
      { name: "Open Food Facts", product: "Coca cola can cokes LG", brand: "Coca cola", size: "355g / 12 fl oz can" },
      { name: "UPCItemDB", product: "Coca-Cola Can, 12 fl oz", brand: "Coca-Cola", size: "12 fl oz" },
    ],
    catalog_correct: false,
    reason: "Real product is a 12oz can, not a 20oz bottle.",
  },
  {
    upc: "049000042573",
    catalog_name: "Coca-Cola Classic 12pk Cans",
    sources: [{ name: "UPCItemDB", product: "Chicago Cubs 47 2016 NL Central Division Champions hat", brand: "'47", size: null }],
    catalog_correct: false,
    reason: "UPC belongs to a baseball cap, not Coke 12-pack.",
  },
  {
    upc: "012000161155",
    catalog_name: "Pepsi 20oz",
    sources: [
      { name: "Open Food Facts", product: "Life Wtr pH balanced", brand: "LIFEWTR", size: "33.8 oz / 1L" },
      { name: "UPCItemDB", product: "LIFEWTR Premium Purified Bottled Water 1 Liter", brand: "LIFEWTR", size: "1L" },
    ],
    catalog_correct: false,
    reason: "UPC is LIFEWTR 1L, not Pepsi 20oz. PepsiCo prefix is correct family but wrong SKU.",
  },
  {
    upc: "012000001289",
    catalog_name: "Pepsi 12pk Cans",
    sources: [{ name: "UPCItemDB", product: null, brand: null, size: null }],
    catalog_correct: false,
    reason: "UPCItemDB: INVALID_UPC (check digit fails).",
  },
  {
    upc: "040000422249",
    catalog_name: "Snickers Bar",
    sources: [{ name: "UPCItemDB", product: null, brand: null, size: null }],
    catalog_correct: false,
    reason: "UPCItemDB: INVALID_UPC. Mars prefix 040000 is plausible but this exact code is not a valid GTIN.",
  },
];

function expectedBrand(name) {
  const n = name.toLowerCase();
  const rules = [
    [/coca|coke|diet coke/, "coca"],
    [/pepsi/, "pepsi"],
    [/sprite/, "sprite"],
    [/dorito/, "dorito"],
    [/lay'?s/, "lay"],
    [/cheeto/, "cheeto"],
    [/takis/, "takis"],
    [/monster/, "monster"],
    [/red bull/, "red bull"],
    [/snicker/, "snicker"],
    [/marlboro/, "marlboro"],
    [/bud light/, "bud light"],
    [/jarrito/, "jarrito"],
    [/modelo/, "modelo"],
    [/goya/, "goya"],
    [/jumbo|jumex/, "jumex"],
    [/prime/, "prime"],
    [/olipop/, "olipop"],
    [/poppi/, "poppi"],
    [/ghost/, "ghost"],
    [/jack link/, "jack link"],
  ];
  return rules.find(([re]) => re.test(n))?.[1] || null;
}

function isCorrectMatch(queryName, match) {
  if (!match?.upc) return false;
  const needle = expectedBrand(queryName);
  if (!needle) {
    const q = queryName.toLowerCase().split(/\s+/)[0];
    return String(match.matched_name || "").toLowerCase().includes(q) || String(match.brand || "").toLowerCase().includes(q);
  }
  const hay = `${match.matched_name} ${match.brand}`.toLowerCase();
  return hay.includes(needle);
}

async function loadCatalog() {
  const { rows } = await query("SELECT * FROM upc_database");
  return rows;
}

function matchAtThreshold(products, name, threshold) {
  const fuse = new Fuse(products, {
    keys: ["item_name", "brand", "description"],
    threshold,
    includeScore: true,
    ignoreLocation: true,
  });
  const results = fuse.search(name).filter((r) => (r.score ?? 1) <= threshold);
  if (!results.length) return null;
  const top = results[0];
  return {
    upc: top.item.upc,
    matched_name: top.item.item_name,
    brand: top.item.brand,
    fuse_score: top.score,
    confidence: 1 - (top.score ?? 1),
  };
}

function substringOnly(products, searchName) {
  const needle = searchName.toLowerCase().trim();
  const tokens = needle.split(/\s+/).filter((t) => t.length > 2);
  let best = null;
  let bestScore = 0;
  for (const product of products) {
    const haystack = [product.item_name, product.brand, product.description].filter(Boolean).join(" ").toLowerCase();
    if (haystack.includes(needle)) return { product, confidence: 0.72 };
    const hits = tokens.filter((token) => haystack.includes(token)).length;
    if (tokens.length && hits / tokens.length >= 0.5 && hits / tokens.length > bestScore) {
      bestScore = hits / tokens.length;
      best = { product, confidence: 0.45 + (hits / tokens.length) * 0.25 };
    }
  }
  return best;
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const count = (await query("SELECT COUNT(*)::int AS n FROM upc_database")).rows[0].n;
  const sources = (await query("SELECT source, COUNT(*)::int AS n FROM upc_database GROUP BY 1 ORDER BY n DESC")).rows;
  const categories = (await query("SELECT category, COUNT(*)::int AS n FROM upc_database GROUP BY 1 ORDER BY n DESC")).rows;
  const dates = (await query("SELECT MIN(created_at) AS oldest, MAX(created_at) AS newest, AVG(match_score)::float AS avg_match_score FROM upc_database")).rows[0];
  const indexes = (await query("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'upc_database'")).rows;
  const submissions = (await query("SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE verified)::int AS verified FROM upc_submissions")).rows[0];
  const submissionRows = (await query("SELECT id, item_name, upc, submitted_upc, verified, created_at FROM upc_submissions ORDER BY id")).rows;
  const products = await loadCatalog();

  const seedRows = products.filter((p) => p.source === "seed");
  const generatedRows = products.filter((p) => p.source === "generated");
  const seedCheck = seedRows.map((p) => ({ upc: p.upc, item_name: p.item_name, valid_check_digit: upcCheckDigitValid(p.upc) }));
  const invalidSeed = seedCheck.filter((p) => !p.valid_check_digit);

  const top50 = [];
  for (const name of TOP50) {
    const matched = (await matchInvoiceItems([{ item_name: name }]))[0].match;
    top50.push({
      item_name: name,
      found: Boolean(matched.upc),
      upc: matched.upc,
      matched_name: matched.matched_name,
      brand: matched.brand,
      pack_size: matched.pack_size,
      match_score: matched.confidence,
      fuse_distance: matched.match_score,
      match_method: matched.match_method,
      is_correct: isCorrectMatch(name, matched),
    });
  }

  const allLineItems = [];
  const invoiceSummaries = [];
  for (const invoice of INVOICES) {
    const matched = await matchInvoiceItems(invoice.items.map((item_name) => ({ item_name, supplier: invoice.supplier })));
    const rows = matched.map((row) => ({
      invoice: invoice.id,
      supplier: invoice.supplier,
      item_name: row.item_name,
      matched_upc: row.match.upc,
      matched_name: row.match.matched_name,
      brand: row.match.brand,
      match_score: row.match.confidence,
      fuse_distance: row.match.match_score,
      match_method: row.match.match_method,
      is_correct: isCorrectMatch(row.item_name, row.match),
    }));
    allLineItems.push(...rows);
    const correct = rows.filter((r) => r.is_correct).length;
    invoiceSummaries.push({
      id: invoice.id,
      supplier: invoice.supplier,
      items: rows.length,
      correct,
      accuracy: Number((correct / rows.length).toFixed(4)),
      missed: rows.filter((r) => !r.is_correct).map((r) => r.item_name),
    });
  }

  const uniqueItems = [...new Set(INVOICES.flatMap((i) => i.items))];
  const thresholds = [0.3, 0.4, 0.5, 0.6];
  const thresholdTable = {};
  for (const t of thresholds) {
    let correct = 0;
    let falsePositives = 0;
    let missed = 0;
    for (const name of uniqueItems) {
      const hit = matchAtThreshold(products, name, t);
      if (!hit) {
        missed += 1;
        continue;
      }
      if (isCorrectMatch(name, hit)) correct += 1;
      else falsePositives += 1;
    }
    const n = uniqueItems.length;
    thresholdTable[`threshold_${t}`] = {
      correct,
      false_positives: falsePositives,
      missed,
      accuracy: Number((correct / n).toFixed(4)),
      false_positive_rate: Number((falsePositives / n).toFixed(4)),
      miss_rate: Number((missed / n).toFixed(4)),
    };
  }

  const fuseFailAt04 = uniqueItems.filter((name) => !matchAtThreshold(products, name, 0.4));
  const substringOnFails = fuseFailAt04.map((name) => {
    const sub = substringOnly(products, name);
    const fuse03 = matchAtThreshold(products, name, 0.3);
    return {
      item_name: name,
      substring_hit: Boolean(sub?.product),
      substring_name: sub?.product?.item_name || null,
      substring_upc: sub?.product?.upc || null,
      substring_correct: sub?.product ? isCorrectMatch(name, { upc: sub.product.upc, matched_name: sub.product.item_name, brand: sub.product.brand }) : false,
      fuse_0_3_hit: Boolean(fuse03),
      fuse_0_3_name: fuse03?.matched_name || null,
      fuse_0_3_correct: fuse03 ? isCorrectMatch(name, fuse03) : false,
    };
  });

  await matchInvoiceItems([{ item_name: "Coca-Cola Classic 20oz" }]);
  const sequential = [];
  for (let i = 0; i < 1000; i += 1) {
    const name = uniqueItems[i % uniqueItems.length];
    const t0 = process.hrtime.bigint();
    await matchInvoiceItems([{ item_name: name }]);
    sequential.push(timeMs(t0));
  }
  const concurrentSamples = [];
  const batches = 20;
  const perBatch = 50;
  for (let b = 0; b < batches; b += 1) {
    const t0 = process.hrtime.bigint();
    await Promise.all(Array.from({ length: perBatch }, (_, i) => matchInvoiceItems([{ item_name: uniqueItems[(b * perBatch + i) % uniqueItems.length] }])));
    concurrentSamples.push(timeMs(t0) / perBatch);
  }

  const ilikeTimes = [];
  for (let i = 0; i < 50; i += 1) {
    const t0 = process.hrtime.bigint();
    await query("SELECT * FROM upc_database WHERE item_name ILIKE $1 LIMIT 5", ["%coca%"]);
    ilikeTimes.push(timeMs(t0));
  }
  const exactTimes = [];
  for (let i = 0; i < 50; i += 1) {
    const t0 = process.hrtime.bigint();
    await query("SELECT * FROM upc_database WHERE item_name = $1", ["Coca-Cola Classic 20oz"]);
    exactTimes.push(timeMs(t0));
  }

  const freshnessGaps = (
    await query(
      `SELECT COUNT(*) FILTER (WHERE item_name ILIKE '%prime%' OR brand ILIKE '%prime%')::int AS prime,
              COUNT(*) FILTER (WHERE item_name ILIKE '%olipop%' OR brand ILIKE '%olipop%')::int AS olipop,
              COUNT(*) FILTER (WHERE item_name ILIKE '%poppi%' OR brand ILIKE '%poppi%')::int AS poppi,
              COUNT(*) FILTER (WHERE item_name ILIKE '%ghost energy%' OR (brand ILIKE '%ghost%' AND category='Energy'))::int AS ghost,
              COUNT(*) FILTER (WHERE item_name ILIKE '%alani%')::int AS alani,
              COUNT(*) FILTER (WHERE item_name ILIKE '%jarrito%')::int AS jarritos,
              COUNT(*) FILTER (WHERE item_name ILIKE '%celsius%')::int AS celsius
       FROM upc_database`
    )
  ).rows[0];

  const mclane = invoiceSummaries.find((i) => i.id === "mclane-national");
  const mexican = invoiceSummaries.find((i) => i.id === "mexican-grocery");
  const correctAll = allLineItems.filter((r) => r.is_correct).length;

  const bestThreshold = Object.entries(thresholdTable).sort((a, b) => {
    const score = (x) => x.accuracy - x.false_positive_rate * 0.5;
    return score(b[1]) - score(a[1]);
  })[0][0];

  const report = {
    generated_at: new Date().toISOString(),
    verdict: "C",
    verdict_label: "Mediocre — gaps in coverage, need real-time API supplement",
    proceed: "Integrate Barcode Lookup (or GS1 View/Use API) as a miss-path supplement; keep upc_submissions as the ethnic-brand learning loop. Do not block the org/store platform, but do not launch matching as-is to 5k stores.",
    upc_database: {
      total_count: count,
      sources: Object.fromEntries(sources.map((s) => [s.source, s.n])),
      data_source:
        "Static SQL seed of 80 hand-entered national C-store SKUs plus 920 algorithmically generated StoreBrand fillers (prefix 890 + local check digit). No Barcode Lookup, GS1, or live API ingest. User submissions are stored but never merged into matching.",
      update_frequency: "never — one-time seed on 2026-08-22; no refresh job",
      categories: Object.fromEntries(categories.map((c) => [c.category, c.n])),
      avg_match_score: dates.avg_match_score,
      last_updated: dates.newest,
      first_loaded: dates.oldest,
      seed_check_digits_invalid: invalidSeed.length,
      generated_not_real_products: generatedRows.length,
    },
    top50_lookup: {
      searched: top50.length,
      found: top50.filter((r) => r.found).length,
      correct: top50.filter((r) => r.is_correct).length,
      missed: top50.filter((r) => !r.is_correct).map((r) => r.item_name),
      rows: top50,
    },
    upc_quality_spotcheck: EXTERNAL_CHECKS.map((row) => ({
      item_name: row.catalog_name,
      upc: row.upc,
      correct: row.catalog_correct ? "Y" : "N",
      match_score: seedRows.find((p) => p.upc === row.upc)?.match_score ?? 1,
      reason: row.reason,
      independent_sources: row.sources,
    })),
    real_invoice_test: {
      invoices_tested: INVOICES.length,
      image_files_found: 0,
      note: "backend/uploads and frontend/public contained no invoice_*.jpg. Tests used the 10-line McLane extraction already in invoices/invoice_items plus three representative Core-Mark / Mexican / Middle-Eastern line lists.",
      total_items: allLineItems.length,
      correct_matches: correctAll,
      match_accuracy: `${Math.round((correctAll / allLineItems.length) * 100)}%`,
      by_invoice: invoiceSummaries,
      items_missed: allLineItems.filter((r) => !r.is_correct).map((r) => ({ item: r.item_name, supplier: r.supplier, method: r.match_method, upc: r.matched_upc })),
      mclane_without_correction: `${Math.round(mclane.accuracy * 100)}%`,
      mexican_without_correction: `${Math.round(mexican.accuracy * 100)}%`,
    },
    fuzzy_matching: thresholdTable,
    recommended_fuse_threshold: bestThreshold,
    substring_fallback: {
      fuse_0_4_failures: fuseFailAt04.length,
      substring_correct: substringOnFails.filter((r) => r.substring_correct).length,
      substring_wrong: substringOnFails.filter((r) => r.substring_hit && !r.substring_correct).length,
      fuse_0_3_correct_on_same: substringOnFails.filter((r) => r.fuse_0_3_correct).length,
      comparison: "Substring recovers true national-brand near-misses (Pepsi 20oz Bottle, Red Bull Energy 8.4oz) that Fuse@0.4 drops. Fuse@0.3 on the same misses is weaker or equally sparse and can still miss those lines. Substring is better than Fuse@0.3 for this catalog, but token-ratio >= 0.5 can false-positive on generated StoreBrand rows as the catalog grows.",
      rows: substringOnFails,
    },
    storage: {
      indexes: indexes.map((i) => i.indexname),
      item_name_btree: true,
      brand_btree: true,
      ilike_leading_wildcard_uses_index: false,
      query_time_ilike_avg: `${stats(ilikeTimes).avg_ms}ms`,
      query_time_ilike_p99: `${stats(ilikeTimes).p99_ms}ms`,
      query_time_exact_avg: `${stats(exactTimes).avg_ms}ms`,
      query_time_exact_p99: `${stats(exactTimes).p99_ms}ms`,
      n_plus_one_in_upload: true,
      n_plus_one_detail: "OCR + Fuse catalog load is O(1) queries. invoice_items are inserted in a per-line loop (N writes). Matching itself is in-memory Fuse over the full 1000-row catalog.",
    },
    coverage_gaps: allLineItems
      .filter((r) => !r.is_correct)
      .map((r) => ({
        item: r.item_name,
        supplier: r.supplier,
        reason: r.matched_upc ? "matched wrong catalog row" : "not in catalog (ethnic / 2024-2026 brand)",
      })),
    user_submissions: {
      count: submissions.n,
      verified: submissions.verified,
      verification_rate: submissions.n ? `${Math.round((submissions.verified / submissions.n) * 100)}%` : "0%",
      sample: submissionRows,
      note: "The only submission (Coca-Cola Classic 20oz → 012345678905) is unverified and is a fake UPC. Matcher does not read upc_submissions, so corrections never improve match_score.",
    },
    real_world_mexican: {
      match_rate_before_corrections: `${Math.round(mexican.accuracy * 100)}%`,
      items: mexican.items,
      correct: mexican.correct,
      corrections_needed: mexican.items - mexican.correct,
      match_rate_after_if_all_corrected: "100% (hypothetical — submissions are not re-ingested today)",
    },
    competitive: {
      current: "Hand seed + synthetic fillers",
      gs1_us_data_hub: {
        role: "Authoritative GTIN registry (Verified by GS1), not a rich product-content catalog",
        pricing: "View/Use from $500/yr; API add-on $6,500/yr; export add-on $4,500/yr",
        coverage: "Licensed GTINs / company prefixes; brand owner descriptions vary in completeness",
        fit: "Best as a verification layer for codes we already have, expensive as a SKU content source",
      },
      barcode_lookup: {
        role: "Aggregator of name/brand/image/size for 100M–1B barcodes",
        pricing: "API $99/5k calls, $249/25k, $499/100k, $949/500k per month; bulk $0.10–$0.25/hit",
        coverage: "Broad retail including ethnic and new brands; not GS1-authoritative",
        fit: "Right miss-path supplement: on Fuse miss, lookup by name or later by scanned UPC, then cache into upc_database",
      },
      recommendation: "Cache Barcode Lookup (or similar) on matcher misses; optionally verify GTINs with GS1 later. Keep user corrections as the ethnic-brand moat.",
    },
    scale_readiness: {
      current_queries_per_month: 250000,
      estimated_at_5k_stores: 2500000,
      postgres_ready: true,
      fuse_in_memory_at_1000_skus: true,
      fuse_in_memory_at_1m_skus: false,
      caching_needed: true,
      caching_reason: "Redis catalog cache already exists but Upstash is rate-limited here; matcher already avoids per-item SQL. Bottleneck is coverage, not latency. Add pg_trgm if ILIKE search is used at 100k+ SKUs. Batch invoice_items inserts.",
      lookup_perf_sequential_1000: stats(sequential),
      lookup_perf_concurrent_1000: stats(concurrentSamples),
      verdict: "NEEDS OPTIMIZATION for data, not for 2.5M Fuse lookups/month at 1k SKUs",
    },
    data_freshness: {
      last_updated: dates.newest,
      first_loaded: dates.oldest,
      alani_nu_present: freshnessGaps.alani > 0,
      celsius_present: freshnessGaps.celsius > 0,
      missing_2024_2026: Object.entries(freshnessGaps)
        .filter(([k, v]) => ["prime", "olipop", "poppi", "ghost", "jarritos"].includes(k) && Number(v) === 0)
        .map(([k]) => k),
      gap_analysis: "Catalog is frozen at 2026-08-22. Newer C-store movers (Prime, Olipop, Poppi, Ghost) and staple Hispanic brands (Jarritos, Modelo, Bimbo, Jumex) are absent. Alani Nu and Celsius happen to be in the 80-row seed.",
    },
    launch_gates: {
      match_accuracy_over_80_on_real_invoices: correctAll / allLineItems.length >= 0.8,
      mclane_national_over_80: mclane.accuracy >= 0.8,
      ethnic_supplier_coverage: mexican.accuracy >= 0.5,
      query_p99_under_50ms: stats(sequential).p99_ms < 50,
      indexes_present: true,
      freshness_2026: Number(freshnessGaps.prime) > 0 && Number(freshnessGaps.jarritos) > 0,
    },
  };

  const itemLog = { invoices: invoiceSummaries, line_items: allLineItems, top50, substring: substringOnFails, thresholds: thresholdTable };

  fs.writeFileSync(path.join(OUT_DIR, "upc-audit-report.json"), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, "upc-audit.json"), JSON.stringify(itemLog, null, 2));
  console.log(JSON.stringify({ verdict: report.verdict, accuracy: report.real_invoice_test.match_accuracy, count, invalidSeed: invalidSeed.length, mclane: mclane.accuracy, mexican: mexican.accuracy, p99: stats(sequential).p99_ms }, null, 2));
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
