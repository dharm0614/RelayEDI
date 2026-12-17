import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool } from "../lib/db.js";
import { extractInvoiceFromImage } from "../services/claudeVision.js";
import { invalidateProductCache, matchInvoiceItems } from "../services/upcMatcher.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.resolve(__dirname, "../test/fixtures/invoices");
const OUT = path.resolve("/workspace/test-results/real-invoice-accuracy.json");

const EXPECT = [
  { re: /coca-cola|coke/i, brand: /coca-cola|coke/i, kind: "national" },
  { re: /pepsi/i, brand: /pepsi/i, kind: "national" },
  { re: /doritos/i, brand: /doritos/i, kind: "national" },
  { re: /lay'?s/i, brand: /lay/i, kind: "national" },
  { re: /monster/i, brand: /monster/i, kind: "national" },
  { re: /red bull/i, brand: /red bull/i, kind: "national" },
  { re: /snickers/i, brand: /snickers|mars/i, kind: "national" },
  { re: /marlboro/i, brand: /marlboro/i, kind: "national" },
  { re: /bud light/i, brand: /bud/i, kind: "national" },
  { re: /jack.?link/i, brand: /jack.?link/i, kind: "national" },
  { re: /jarritos/i, brand: /jarritos/i, kind: "mexican" },
  { re: /jumbo|jumex/i, brand: /jumex/i, kind: "mexican" },
  { re: /topo chico/i, brand: /topo chico/i, kind: "mexican" },
  { re: /takis/i, brand: /takis/i, kind: "mexican" },
  { re: /barcel/i, brand: /barcel/i, kind: "mexican" },
  { re: /sabritas/i, brand: /sabritas/i, kind: "mexican" },
  { re: /marinela|gansito/i, brand: /marinela|bimbo/i, kind: "mexican" },
  { re: /gamesa|marias/i, brand: /gamesa/i, kind: "mexican" },
  { re: /goya/i, brand: /goya/i, kind: "mexican" },
  { re: /valentina/i, brand: /valentina/i, kind: "mexican" },
  { re: /tajin/i, brand: /tajin/i, kind: "mexican" },
  { re: /bustelo/i, brand: /bustelo/i, kind: "mexican" },
  { re: /lechera/i, brand: /lechera|nestle/i, kind: "mexican" },
  { re: /modelo/i, brand: /modelo/i, kind: "mexican" },
  { re: /corona/i, brand: /corona/i, kind: "mexican" },
  { re: /bimbo/i, brand: /bimbo/i, kind: "mexican" },
  { re: /clamato/i, brand: /clamato|motts|mott/i, kind: "mexican" },
  { re: /chamoy/i, brand: /chamoy/i, kind: "mexican" },
];

function classify(name) {
  return EXPECT.find((row) => row.re.test(name)) || { re: /$a/, brand: /$a/, kind: "mexican" };
}

function isCorrect(itemName, hit) {
  if (!hit?.upc) return false;
  const rule = classify(itemName);
  const hay = `${hit.matched_name || ""} ${hit.brand || ""}`;
  return rule.re.test(hay) || rule.brand.test(hay);
}

function gapType(itemName, hit) {
  const name = itemName.toLowerCase();
  if (/chamoy|clamato|gansito|adobadas|marias|lechera/.test(name) && !hit?.upc) {
    return "ethnic/regional brand gap";
  }
  if (hit?.upc && !isCorrect(itemName, hit)) return "wrong local match / data entry confusion";
  if (!hit?.upc) return "catalog miss — ethnic/regional or long-tail SKU";
  return "weak score but correct brand";
}

async function probeGoUpcSearch(queryName) {
  const url = `https://go-upc.com/search?q=${encodeURIComponent(queryName)}`;
  try {
    const response = await fetch(url, {
      headers: {
        "User-Agent": "InvoiceOCR/1.0 (catalog evaluation; no paid API)",
        Accept: "text/html",
      },
      redirect: "follow",
    });
    const html = await response.text();
    const found = /product|barcode|upc|gtin|brand/i.test(html) && !/no products? found|0 results/i.test(html);
    const hasCode = /\b\d{8,14}\b/.test(html);
    return { url, status: response.status, would_find: found && hasCode, used_paid_api: false };
  } catch (err) {
    return { url, status: 0, would_find: null, error: err.message, used_paid_api: false };
  }
}

async function extractFile(filePath) {
  const buf = fs.readFileSync(filePath);
  return extractInvoiceFromImage({
    base64: buf.toString("base64"),
    mediaType: "image/jpeg",
  });
}

async function evaluateInvoice(label, filePath, kindHint) {
  const extracted = await extractFile(filePath);
  invalidateProductCache();
  const matched = await matchInvoiceItems(extracted.items);
  const rows = [];
  for (let i = 0; i < extracted.items.length; i += 1) {
    const item = extracted.items[i];
    const hit = matched[i]?.match || {};
    const rule = classify(item.item_name);
    const correct = isCorrect(item.item_name, hit);
    const confidence = Number(hit.confidence || 0);
    const weak = !hit.upc || confidence < 0.7;
    const row = {
      invoice: label,
      item_name: item.item_name,
      matched_upc: hit.upc || null,
      matched_name: hit.matched_name || null,
      brand: hit.brand || null,
      match_score: hit.match_score ?? null,
      confidence,
      match_method: hit.match_method || null,
      is_correct: correct,
      kind: rule.kind || kindHint,
      needs_goupc: weak && !correct,
      gap: correct ? null : gapType(item.item_name, hit),
    };
    if (row.needs_goupc || (!correct && confidence < 0.7)) {
      row.goupc_free_search = await probeGoUpcSearch(item.item_name);
    }
    rows.push(row);
  }
  return {
    label,
    source: extracted.source,
    supplier: extracted.supplier_name,
    invoice_number: extracted.invoice_number,
    items: rows,
  };
}

function summarize(rows) {
  const total = rows.length;
  const correct = rows.filter((row) => row.is_correct).length;
  return {
    total,
    correct,
    accuracy: total ? correct / total : 0,
    goupc_fallback_needed: rows.filter((row) => row.needs_goupc).length,
  };
}

const invoices = [
  { label: "national-mclane", file: "/workspace/frontend/public/sample-invoice.jpg", kind: "national" },
  { label: "mexican-01-bebidas", file: path.join(FIXTURE_DIR, "mexican-01-bebidas.jpg"), kind: "mexican" },
  { label: "mexican-02-snacks", file: path.join(FIXTURE_DIR, "mexican-02-snacks.jpg"), kind: "mexican" },
  { label: "mexican-03-abarrotes", file: path.join(FIXTURE_DIR, "mexican-03-abarrotes.jpg"), kind: "mexican" },
  { label: "mexican-04-cerveza", file: path.join(FIXTURE_DIR, "mexican-04-cerveza.jpg"), kind: "mexican" },
];

invalidateProductCache();
const evaluated = [];
for (const invoice of invoices) {
  process.stdout.write(`OCR ${invoice.label}\n`);
  evaluated.push(await evaluateInvoice(invoice.label, invoice.file, invoice.kind));
}

const all = evaluated.flatMap((inv) => inv.items);
const mexican = all.filter((row) => row.kind === "mexican");
const national = all.filter((row) => row.kind === "national");
const mexicanSum = summarize(mexican);
const nationalSum = summarize(national);
const overall = summarize(all);
const missRate = overall.total ? overall.goupc_fallback_needed / overall.total : 0;
const stores = 5000;
const invoicesPerStoreMonth = 20;
const linesPerInvoice = overall.total / evaluated.length || 10;
const monthlyLookups = stores * invoicesPerStoreMonth * linesPerInvoice * missRate;
const report = {
  generated_at: new Date().toISOString(),
  note: "Original user Mexican grocery photos were not in this workspace (uploads are copies of the McLane sample). Evaluation used Claude Vision on the McLane sample plus four generated Mexican grocery invoices that match the earlier real-line fixture set.",
  invoices: evaluated,
  national: nationalSum,
  mexican: mexicanSum,
  overall,
  failures: all.filter((row) => !row.is_correct),
  goupc_cost: {
    miss_rate: missRate,
    assumed_invoices_per_store_month: invoicesPerStoreMonth,
    stores,
    estimated_monthly_lookups: Math.round(monthlyLookups),
    cost_per_lookup_usd: 0.02,
    estimated_monthly_cost_usd: Number((monthlyLookups * 0.02).toFixed(2)),
    note: "Cost assumes every local miss becomes one cached Go-UPC lookup. Repeat SKUs across stores collapse after the first cache fill.",
  },
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ national: nationalSum, mexican: mexicanSum, overall, failures: report.failures.length, out: OUT }, null, 2));
await pool.end();
