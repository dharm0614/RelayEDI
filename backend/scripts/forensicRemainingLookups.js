/**
 * Public-database lookups for remaining unmatched invoice 23 lines.
 * Does not invent GTINs. Writes reports/forensic-remaining-lookups.json.
 */
import fs from "fs/promises";
import dotenv from "dotenv";
dotenv.config();

const UA = "InvoiceOCR/1.0 forensic";
const GO = process.env.GO_UPC_API_BASE || "https://go-upc.com/api/v1/code";
const KEY = process.env.GO_UPC_API_KEY;

async function getJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json", ...headers },
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  try {
    return { ok: res.ok, status: res.status, json: JSON.parse(text) };
  } catch {
    return { ok: res.ok, status: res.status, text: text.slice(0, 400) };
  }
}

async function offSearch(q) {
  const got = await getJson(
    `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(q)}&search_simple=1&action=process&json=1&page_size=8`
  );
  const products = got.json?.products || [];
  return products.slice(0, 8).map((p) => ({
    code: p.code,
    name: p.product_name || p.product_name_en || null,
    brands: p.brands || null,
    quantity: p.quantity || null,
  }));
}

async function goUpc(code) {
  if (!KEY) return { code, skipped: true };
  const got = await getJson(`${GO}/${code}`, { Authorization: `Bearer ${KEY}` });
  await new Promise((r) => setTimeout(r, 550));
  const p = got.json?.product || got.json;
  return {
    code,
    http: got.status,
    name: p?.name || null,
    brand: p?.brand || null,
    specs: p?.specs || null,
    description: String(p?.description || "").slice(0, 180),
  };
}

async function ddg(q) {
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(12000) });
  const html = await res.text();
  const codes = [...html.matchAll(/\b(\d{8,14})\b/g)].map((m) => m[1]);
  const excerpt = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 500);
  return { q, http: res.status, codes: [...new Set(codes)].slice(0, 16), excerpt };
}

const searches = [
  "Jumex strawberry banana 16.9 oz UPC barcode",
  "Jumex fresa banana 500ml codigo de barras",
  "Jumex nectar fresa banana lata 500ml GTIN",
  "AMP 365 500ml limon UPC barcode",
  "AMP 365 energy drink plastic 500ml lemon GTIN",
  "Jarritos mineral water 16 oz UPC",
  "Jarritos fruit punch 16 oz barcode",
  "Jarritos tamarindo 16 oz UPC",
  "Sangria Senorial 16 oz UPC barcode",
  "Jarritos mandarin 16 oz UPC",
  "Jarritos toronja 16 oz barcode",
  "Jarritos limon 16 oz UPC",
  "Sabritas Rancheritos grande UPC",
  "Sabritas Churrumais grande codigo de barras",
  "Diana Alboroto 5.18 oz UPC",
  "Diana Nacho Jalapeno 3.84 oz barcode",
  "Manzelazo cacahuate japones 148g UPC",
  "Bubbaloo mora azul codigo de barras",
  "Bubbaloo platano UPC Adams",
  "Bubbaloo pik pina codigo de barras",
];

const knownCodes = [
  "076406023103",
  "076406668205",
  "090478415017",
  "090478321004",
  "090478210445",
  "012000126345",
  "7501073831551",
];

const out = { go: [], off: [], web: [] };
for (const code of knownCodes) {
  out.go.push(await goUpc(code));
}
for (const q of [
  "jumex strawberry banana 500",
  "amp 365 lemon 500",
  "jarritos 16oz",
  "sangria senorial 16",
  "sabritas rancheritos",
  "sabritas churrumais",
  "diana alboroto",
  "diana nacho jalapeno",
  "manzelazo cacahuate",
  "bubbaloo mora azul",
  "bubbaloo platano",
  "bubbaloo pina",
]) {
  out.off.push({ q, hits: await offSearch(q) });
}
for (const q of searches) {
  out.web.push(await ddg(q));
}

await fs.mkdir("reports", { recursive: true });
await fs.writeFile("reports/forensic-remaining-lookups.json", JSON.stringify(out, null, 2));
console.log(JSON.stringify({ go: out.go, off: out.off, web: out.web.map((w) => ({ q: w.q, codes: w.codes })) }, null, 2));
