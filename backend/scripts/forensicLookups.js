import fs from "fs/promises";
import dotenv from "dotenv";
dotenv.config();

const UA = "InvoiceOCR/1.0 forensic";
const GO = process.env.GO_UPC_API_BASE || "https://go-upc.com/api/v1/code";
const KEY = process.env.GO_UPC_API_KEY;

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json", ...headers }, signal: AbortSignal.timeout(20000) });
  const text = await res.text();
  try {
    return { ok: res.ok, status: res.status, json: JSON.parse(text) };
  } catch {
    return { ok: res.ok, status: res.status, text: text.slice(0, 400) };
  }
}

async function offCode(code) {
  const got = await getJson(`https://world.openfoodfacts.org/api/v2/product/${code}.json`);
  const p = got.json?.product;
  if (!p) return { code, status: got.json?.status, http: got.status };
  return {
    code,
    name: p.product_name || p.product_name_en || null,
    brands: p.brands || null,
    quantity: p.quantity || null,
    product_quantity: p.product_quantity || null,
    unit: p.product_quantity_unit || null,
  };
}

async function goUpc(code) {
  if (!KEY) return { code, skipped: true };
  const got = await getJson(`${GO}/${code}`, { Authorization: `Bearer ${KEY}` });
  await new Promise((r) => setTimeout(r, 550));
  const p = got.json?.product || got.json;
  return {
    code,
    http: got.status,
    name: p?.name || p?.product?.name || null,
    brand: p?.brand || null,
    specs: p?.specs || null,
    description: String(p?.description || "").slice(0, 200),
  };
}

async function ddg(q) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(12000) });
  const html = await res.text();
  const codes = [...html.matchAll(/\b(\d{8,14})\b/g)].map((m) => m[1]);
  const excerpt = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 400);
  return { q, http: res.status, codes: [...new Set(codes)].slice(0, 12), excerpt };
}

const codes = [
  "7501013100990",
  "7501013107340",
  "33268354",
  "076406668205",
  "076406023103",
  "896650001692",
  "896650001777",
  "896650001814",
  "896650001487",
  "090478210445",
  "090478321004",
];

const codeHits = [];
for (const code of codes) {
  codeHits.push({ off: await offCode(code), goupc: await goUpc(code) });
}

const searches = [];
for (const q of [
  "Jumex strawberry banana 16.9 oz UPC",
  "Jumex fresa banana 500ml codigo de barras",
  "Jarritos 16 oz mandarin UPC barcode",
  "Sangria Senorial 16 oz UPC",
  "Penafiel naranja 600ml UPC",
  "Penafiel mangada 600ml codigo",
  "AMP 365 500ml limon UPC",
  "Aloevine pineapple 500ml UPC 896650",
  "Zambos picositos 155g UPC",
  "Bubbaloo mora azul codigo de barras",
]) {
  searches.push(await ddg(q));
}

const out = { codeHits, searches };
await fs.mkdir("reports", { recursive: true });
await fs.writeFile("reports/forensic-lookups.json", JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
