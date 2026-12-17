/**
 * Kroger API + HEB / Walmart US / Target search pages for US-market packs.
 */
export const US_RETAILER_HOSTS = [
  { id: "walmart_us", host: "www.walmart.com", search: (q) => `https://www.walmart.com/search?q=${encodeURIComponent(q)}` },
  { id: "heb_us", host: "www.heb.com", search: (q) => `https://www.heb.com/search/?q=${encodeURIComponent(q)}` },
  { id: "target", host: "www.target.com", search: (q) => `https://www.target.com/s?searchTerm=${encodeURIComponent(q)}` },
];

export function krogerConfigured() {
  return Boolean(process.env.KROGER_CLIENT_ID && process.env.KROGER_CLIENT_SECRET);
}

export async function krogerAccessToken({ fetchImpl = fetch } = {}) {
  const id = process.env.KROGER_CLIENT_ID;
  const secret = process.env.KROGER_CLIENT_SECRET;
  if (!id || !secret) return { token: null, skip: "kroger_no_credentials" };
  const auth = Buffer.from(`${id}:${secret}`).toString("base64");
  try {
    const response = await fetchImpl("https://api.kroger.com/v1/connect/oauth2/token", {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials&scope=product.compact",
      signal: AbortSignal.timeout(15000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.access_token) {
      return { token: null, skip: `kroger_token_${response.status}` };
    }
    return { token: body.access_token, skip: null };
  } catch (err) {
    return { token: null, skip: err.message || "kroger_token_error" };
  }
}

export function mapKrogerProduct(item) {
  const upc = String(item?.upc || item?.productId || "").replace(/\D/g, "");
  const item_name = String(item?.description || item?.brand || "").trim();
  if (!upc || !item_name) return null;
  const size = item?.items?.[0]?.size || item?.size || null;
  return {
    upc,
    item_name,
    brand: item?.brand || null,
    size,
    source: "retailer_us:kroger",
    image_url: item?.images?.[0]?.sizes?.[0]?.url || null,
  };
}

export async function searchKrogerProducts(queryName, { fetchImpl = fetch } = {}) {
  if (!krogerConfigured()) return { hits: [], errors: [{ retailer: "kroger", skipped: "kroger_no_credentials" }] };
  const auth = await krogerAccessToken({ fetchImpl });
  if (!auth.token) return { hits: [], errors: [{ retailer: "kroger", skipped: auth.skip }] };
  const url = `https://api.kroger.com/v1/products?filter.term=${encodeURIComponent(queryName)}&filter.limit=8`;
  try {
    const response = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${auth.token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      return { hits: [], errors: [{ retailer: "kroger", status: response.status, error: "kroger_search_failed" }] };
    }
    const hits = (body.data || []).map(mapKrogerProduct).filter(Boolean);
    return { hits, errors: [] };
  } catch (err) {
    return { hits: [], errors: [{ retailer: "kroger", error: err.message }] };
  }
}
