/**
 * After Go-UPC misses, try UPCitemdb → Barcode Lookup → EAN-Search.
 * Never invent a GTIN. Missing keys are returned as a visible skip reason.
 */
import { isValidGtin, normalizeGtin } from "../lib/gtin.js";

function mapProduct({ upc, item_name, brand, size, source, image_url = null }) {
  const code = normalizeGtin(upc);
  if (!isValidGtin(code)) return null;
  return {
    upc: code,
    item_name: String(item_name || "").trim().slice(0, 240) || code,
    brand: brand || null,
    pack_size: size || null,
    size: size || null,
    source,
    image_url,
  };
}

async function fetchJson(url, { headers = {}, timeoutMs = 12000 } = {}) {
  try {
    const response = await fetch(url, {
      headers: { Accept: "application/json", ...headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { ok: response.ok, status: response.status, body, text };
  } catch (err) {
    return { ok: false, status: 0, body: null, error: err.message };
  }
}

export async function lookupUpcItemDb(code) {
  const url = `https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(code)}`;
  const got = await fetchJson(url);
  if (!got.ok) return { product: null, skip: `upcitemdb_${got.status || got.error || "error"}` };
  const item = got.body?.items?.[0];
  if (!item) return { product: null, skip: "upcitemdb_miss" };
  return {
    product: mapProduct({
      upc: item.upc || item.ean || code,
      item_name: item.title,
      brand: item.brand,
      size: item.size,
      source: "upcitemdb",
      image_url: Array.isArray(item.images) ? item.images[0] : null,
    }),
    skip: null,
  };
}

export async function lookupBarcodeLookup(code) {
  const key = process.env.BARCODE_LOOKUP_API_KEY;
  if (!key) return { product: null, skip: "barcode_lookup_no_key" };
  const url = `https://api.barcodelookup.com/v3/products?barcode=${encodeURIComponent(code)}&key=${encodeURIComponent(key)}`;
  const got = await fetchJson(url);
  if (!got.ok) return { product: null, skip: `barcode_lookup_${got.status || got.error || "error"}` };
  const item = got.body?.products?.[0];
  if (!item) return { product: null, skip: "barcode_lookup_miss" };
  return {
    product: mapProduct({
      upc: item.barcode_number || code,
      item_name: item.title || item.product_name,
      brand: item.brand,
      size: item.size,
      source: "barcode_lookup",
      image_url: Array.isArray(item.images) ? item.images[0] : null,
    }),
    skip: null,
  };
}

export async function lookupEanSearch(code) {
  const token = process.env.EAN_SEARCH_API_TOKEN;
  if (!token) return { product: null, skip: "ean_search_no_token" };
  const url = `https://api.ean-search.org/api?token=${encodeURIComponent(token)}&op=barcode-lookup&ean=${encodeURIComponent(code)}&format=json`;
  const got = await fetchJson(url);
  if (!got.ok) return { product: null, skip: `ean_search_${got.status || got.error || "error"}` };
  const item = Array.isArray(got.body) ? got.body[0] : got.body;
  if (!item?.name && !item?.ean) return { product: null, skip: "ean_search_miss" };
  return {
    product: mapProduct({
      upc: item.ean || code,
      item_name: item.name,
      brand: item.category || null,
      size: null,
      source: "ean_search",
    }),
    skip: null,
  };
}

export async function lookupBarcodeChain(code, { skip = [] } = {}) {
  const digits = normalizeGtin(code);
  if (!isValidGtin(digits)) return { product: null, tried: [], skip: "invalid_gtin" };
  const tried = [];
  const chain = [
    ["upcitemdb", lookupUpcItemDb],
    ["barcode_lookup", lookupBarcodeLookup],
    ["ean_search", lookupEanSearch],
  ];
  for (const [name, fn] of chain) {
    if (skip.includes(name)) continue;
    const result = await fn(digits);
    tried.push({ source: name, skip: result.skip || null, hit: Boolean(result.product) });
    if (result.product) return { product: result.product, tried, skip: null };
  }
  return { product: null, tried, skip: "chain_miss" };
}
