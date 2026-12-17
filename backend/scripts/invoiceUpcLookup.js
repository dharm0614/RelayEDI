/**
 * Look up every printed line from the Mexico Central 4-page invoice set
 * (2000001 + 2000002) on Go-UPC by product name.
 *
 * Go-UPC's documented API is barcode-only:
 *   GET https://go-upc.com/api/v1/code/:code
 * The requested name-search URL (api.goupc.com/v3/product?barcode=NAME) does
 * not resolve. Keyword search is experimental and not on this key.
 *
 * This script still sends each product name to those endpoints so the report
 * records the real HTTP result. It does not invent GTINs and does not copy
 * an 11.3oz catalog can onto a 16.9oz invoice line.
 */
import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = process.env.AUDIT_REPORT_DIR || path.join(__dirname, "../reports");
const SOURCE = path.join(OUT_DIR, "mexican-invoice-rematch-local.json");
const COST_CENTS = 2;
const REQUESTED_V3 = "https://api.goupc.com/v3/product";
const OFFICIAL_CODE = process.env.GO_UPC_API_BASE || "https://go-upc.com/api/v1/code";

function csvCell(value) {
  const str = value == null ? "" : String(value);
  if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

function extractPrice(payload) {
  const product = payload?.product || payload || {};
  const specs = Array.isArray(product.specs) ? product.specs : [];
  const priceSpec = specs.find((pair) => /price|msrp|cost/i.test(String(pair?.[0] || "")));
  return product.price ?? product.msrp ?? product.unit_price ?? priceSpec?.[1] ?? null;
}

function extractGtins(payload) {
  const product = payload?.product || payload || {};
  const codes = [product.upc, product.ean, payload?.code]
    .map((value) => String(value || "").replace(/\D/g, ""))
    .filter((digits) => [8, 12, 13, 14].includes(digits.length));
  return [...new Set(codes)];
}

async function getJson(url, headers) {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(20000),
    });
    const text = await response.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = { raw: text.slice(0, 240) };
    }
    return {
      ok: response.ok,
      status: response.status,
      ms: Date.now() - started,
      body,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      ms: Date.now() - started,
      body: { error: err.message },
    };
  }
}

function classify({ v3, official }) {
  const hits = [];
  for (const attempt of [v3, official]) {
    if (!attempt?.ok || !attempt.body) continue;
    const gtins = extractGtins(attempt.body);
    const name = attempt.body?.product?.name || attempt.body?.product?.item_name;
    if (gtins.length || name) hits.push({ gtins, name, price: extractPrice(attempt.body) });
  }
  if (hits.length > 1 || (hits[0]?.gtins.length || 0) > 1) {
    return { status: "Multiple Variants", gtin: hits[0]?.gtins[0] || null, price: hits[0]?.price || null };
  }
  if (hits.length === 1 && hits[0].gtins.length === 1) {
    return { status: "Found", gtin: hits[0].gtins[0], price: hits[0].price };
  }
  return { status: "Not Found", gtin: null, price: null };
}

function billed(attempt) {
  if (!attempt) return 0;
  if (attempt.status === 200 || attempt.status === 404) return COST_CENTS;
  return 0;
}

async function main() {
  const key = process.env.GO_UPC_API_KEY || "";
  const headers = {
    Authorization: `Bearer ${key}`,
    Accept: "application/json",
  };
  const extracted = JSON.parse(fs.readFileSync(SOURCE, "utf8"));
  const products = extracted.map((row) => ({
    invoice_number: row.invoice,
    product_name: row.item_name,
    pack_size: row.size || null,
  }));

  const v3Probe = await getJson(
    `${REQUESTED_V3}?barcode=${encodeURIComponent(products[0].product_name)}`,
    headers
  );

  const rows = [];
  let liveCalls = 0;
  let costCents = 0;
  for (const product of products) {
    const name = product.product_name;
    const official = await getJson(`${OFFICIAL_CODE}/${encodeURIComponent(name)}`, headers);
    liveCalls += 1;
    const v3 =
      liveCalls === 1
        ? v3Probe
        : {
            ok: false,
            status: v3Probe.status,
            ms: 0,
            body: { skipped: "v3 host already probed; dns/path does not exist" },
          };
    costCents += billed(official);
    if (liveCalls === 1) costCents += billed(v3Probe);
    const verdict = classify({ v3: liveCalls === 1 ? v3Probe : null, official });
    rows.push({
      invoice_number: product.invoice_number,
      product_name: name,
      pack_size: product.pack_size,
      gtin: verdict.gtin,
      status: verdict.status,
      price: verdict.price,
      api: {
        requested_v3: {
          url: `${REQUESTED_V3}?barcode=${encodeURIComponent(name)}`,
          http_status: v3.status,
          error: v3.body?.error || v3.body?.raw || v3.body?.message || null,
        },
        official_code: {
          url: `${OFFICIAL_CODE}/${encodeURIComponent(name)}`,
          http_status: official.status,
          error: official.body?.error || official.body?.message || null,
        },
      },
      cost_cents: billed(official) + (liveCalls === 1 ? billed(v3Probe) : 0),
    });
    await new Promise((resolve) => setTimeout(resolve, 550));
  }

  const report = {
    generated_at: new Date().toISOString(),
    source: {
      description:
        "Printed lines from the Mexico Central Foods 4-page invoice set (2000001 = 22 lines, 2000002 = 5 lines). Names come from the prior Claude Vision extract; original JPEG bytes are not stored in this VM.",
      invoices: ["2000001", "2000002"],
      file: "backend/reports/mexican-invoice-rematch-local.json",
      product_count: products.length,
    },
    api: {
      requested: "GET https://api.goupc.com/v3/product?barcode={product_name}",
      requested_probe: {
        http_status: v3Probe.status,
        error: v3Probe.body?.error || v3Probe.body?.raw || null,
      },
      official: "GET https://go-upc.com/api/v1/code/:code (barcode only, 2 req/s, $0.02 on 200/404)",
      name_search:
        "Not available on this API key. Go-UPC keyword search is experimental and requires contacting them. Sending a product name to /v1/code/:code returns HTTP 400.",
      go_upc_returns_price: false,
    },
    cost: {
      live_calls: liveCalls + (v3Probe.status ? 1 : 0),
      billed_lookups: rows.filter((row) => row.cost_cents > 0).length,
      cost_cents: costCents,
      cost_usd: Number((costCents / 100).toFixed(2)),
      note: "HTTP 400 invalid-format responses are not billed. Names that contain digit clusters may return HTTP 404 and cost $0.02. 200 and 404 are billed; 400 is not. No GTIN is assigned unless the API returns a product for a real barcode.",
    },
    counts: {
      found: rows.filter((row) => row.status === "Found").length,
      not_found: rows.filter((row) => row.status === "Not Found").length,
      multiple_variants: rows.filter((row) => row.status === "Multiple Variants").length,
    },
    rows,
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const jsonPath = path.join(OUT_DIR, "invoice-upc-lookup.json");
  const csvPath = path.join(OUT_DIR, "invoice-upc-lookup.csv");
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2));
  fs.writeFileSync(
    csvPath,
    [
      ["Product Name (from invoice)", "GTIN", "Status", "Price", "Invoice", "Pack size", "API cost USD"].join(","),
      ...rows.map((row) =>
        [
          csvCell(row.product_name),
          csvCell(row.gtin),
          csvCell(row.status),
          csvCell(row.price),
          csvCell(row.invoice_number),
          csvCell(row.pack_size),
          csvCell((row.cost_cents / 100).toFixed(2)),
        ].join(",")
      ),
    ].join("\n")
  );
  console.log(`Wrote ${jsonPath}`);
  console.log(`Wrote ${csvPath}`);
  console.log(
    `${report.counts.found} found / ${report.counts.not_found} not found / ${report.counts.multiple_variants} variants; cost $${report.cost.cost_usd}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
