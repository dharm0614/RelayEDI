/**
 * Mass Mexican GTIN harvest from public Open *Facts APIs.
 *
 * GS1 Mexico has no public dump. SAT CPS (c_ClaveProdServ) is a tax class
 * list with no barcodes. Retailer sites (Walmart MX, Mercado Libre) block
 * datacenter IPs. Open Food Facts / Products / Beauty are ODbL and already
 * used by this catalog — this pass exhausts Mexico-tagged products and
 * GS1 prefix 750 instead of sampling a dozen beverage brands.
 */
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { isValidGtin, normalizeGtin } from "./gtin.js";
import { pickOffProductName } from "./catalogName.js";
import { extractSize } from "../services/sizeExtractorService.js";

export const GS1_MEXICO_PREFIX = "750";

export const OFF_HOSTS = {
  open_food_facts: process.env.OFF_HOST || "https://world.openfoodfacts.org",
  open_products_facts: process.env.OPF_HOST || "https://world.openproductsfacts.org",
  open_beauty_facts: process.env.OBF_HOST || "https://world.openbeautyfacts.org",
};

/** Convenience / Mexican CPG brands that show up on Core-Mark and Mexico Central invoices. */
export const MEXICAN_CPG_BRANDS = [
  "Jumex",
  "Jarritos",
  "Electrolit",
  "Vive 100",
  "Aloevine",
  "Boing",
  "Paketazo",
  "Topo Chico",
  "Penafiel",
  "Peñafiel",
  "Sidral Mundet",
  "Squirt",
  "Pascual",
  "Ricolino",
  "Sonrics",
  "Pulparindo",
  "Lucas",
  "Duvalin",
  "Barcel",
  "Sabritas",
  "Takis",
  "Gamesa",
  "Marinela",
  "Bimbo",
  "Lala",
  "Alpura",
  "La Costena",
  "La Costeña",
  "Herdez",
  "Valentina",
  "Tajin",
  "Tajín",
  "Bonafont",
  "Epura",
  "Ciel",
  "Modelo",
  "Corona Extra",
  "Victoria cerveza",
  "Tecate",
  "FUD",
  "La Lechera",
  "Media Crema",
  "Clamato",
  "Volt Blue",
  "Volt Dark",
  "AMP energy",
  "AMP 365",
  "Riccos",
  "Foco",
  "Naturas",
  "Zanamia",
  "Adrenalina",
  "Raptor",
  "Sangria Senorial",
  "Sangría Señorial",
  "Clorets",
  "Bubbaloo",
  "El Mexicano",
  "Cheetos",
  "Tostitos",
  "Doritos",
  "Adams",
  "Paketaxo",
  "Del Valle",
  "Coca-Cola",
  "De la Rosa",
  "Vero",
  "Pelon Pelo Rico",
  "Pelón Pelo Rico",
  "Bufalo",
  "Búfalo",
  "Sol cerveza",
  "Dos Equis",
  "Pacifico",
  "Pacífico",
  "HEB",
];

export function isGs1MexicoGtin(upc) {
  return String(upc || "").startsWith(GS1_MEXICO_PREFIX);
}

export function mentionsMexico(product) {
  const blob = `${product?.countries || ""} ${(product?.countries_tags || []).join(" ")} ${
    product?.origins || ""
  } ${product?.manufacturing_places || ""}`.toLowerCase();
  return /mexico|en:mx|méxico/.test(blob);
}

export function mexicanBarcodeWeight(upc, product) {
  if (isGs1MexicoGtin(upc)) return 16;
  if (mentionsMexico(product)) return 14;
  return 9;
}

function mapCategory(raw, fallback) {
  const text = String(raw || "").toLowerCase();
  if (/tobacco|cigar|cigarette|nicotine|heatstick/.test(text)) return "Tobacco";
  if (/(?<!root |ginger )(\bbeer\b|seltzer|alcohol|wine|spirit|\bmalt\b|tequila|vodka)/.test(text)) {
    return "Alcohol";
  }
  if (/energy drink|energy-drink|\bvolt\b|\bamp energy\b/.test(text)) return "Energy";
  if (/candy|candies|chocolate bar|confection|gummy|gummies|skittle|snicker|bonbon|chewing gum/.test(text)) {
    return "Candy";
  }
  if (/ice cream|ice-cream|frozen pizza|frozen dessert|pizza roll|hot pocket|\bfrozen\b/.test(text)) {
    return "Frozen";
  }
  if (/yogurt|yoghurt|cream cheese|cottage cheese|\bcheeses\b|\bmilks\b/.test(text)) return "Dairy";
  if (/soda|soft drink|beverage|water|juice|tea|coffee|nectar/.test(text)) return "Beverages";
  if (/chip|crisp|snack|pretzel|popcorn|cookie|biscuit|\bnuts\b|takis/.test(text)) return "Snacks";
  if (/bread|bakery|pastry|bimbo|marinela/.test(text)) return "Bakery";
  return fallback || "Grocery";
}

export function offProductToRow(product, source = "open_food_facts") {
  const code = String(product?.code || product?._id || "").replace(/\D/g, "");
  if (!code || code.startsWith("200")) return null;
  const upc = normalizeGtin(code);
  if (!isValidGtin(upc)) return null;
  const item_name = pickOffProductName(product);
  if (item_name.length < 3) return null;
  const extraNames = [product.product_name, product.product_name_en, product.product_name_es, product.generic_name]
    .map((value) => String(value || "").replace(/\s+/g, " ").trim())
    .filter((value) => value && value !== item_name);
  return {
    upc,
    item_name: item_name.slice(0, 240),
    brand: String(product.brands || item_name.split(/\s+/)[0])
      .split(",")[0]
      .trim()
      .slice(0, 80),
    description: extraNames[0] || product.generic_name || product.categories || null,
    pack_size: product.quantity || null,
    size: extractSize(product.quantity) || extractSize(item_name) || null,
    category: mapCategory(`${product.categories || ""} ${(product.categories_tags || []).join(" ")} ${item_name}`, "Grocery"),
    source,
    weight: mexicanBarcodeWeight(upc, product),
    name_normalized: normalizeName(item_name),
  };
}

export function buildMexicoSearchFeeds({ pageSize = 100 } = {}) {
  const fields = [
    "code",
    "product_name",
    "product_name_en",
    "product_name_es",
    "generic_name",
    "brands",
    "quantity",
    "categories",
    "categories_tags",
    "countries",
    "countries_tags",
    "origins",
    "manufacturing_places",
  ].join(",");
  const feeds = [];
  for (const [source, host] of Object.entries(OFF_HOSTS)) {
    for (const facet of [
      "countries_tags_en=mexico",
      "origins_tags=en:mexico",
      "manufacturing_places_tags=en:mexico",
    ]) {
      feeds.push({
        source,
        kind: "facet",
        host,
        facet,
        pageSize,
        maxPages: Number(process.env.MX_BARCODE_MAX_PAGES || 250),
        urlForPage: (page) =>
          `${host}/api/v2/search?${facet}&page_size=${pageSize}&page=${page}&fields=${fields}`,
      });
    }
  }
  const foodHost = OFF_HOSTS.open_food_facts;
  for (const brand of MEXICAN_CPG_BRANDS) {
    feeds.push({
      source: "open_food_facts",
      kind: "brand",
      host: foodHost,
      brand,
      pageSize,
      maxPages: Number(process.env.MX_BARCODE_BRAND_PAGES || 2),
      urlForPage: (page) =>
        `${foodHost}/cgi/search.pl?search_terms=${encodeURIComponent(brand)}&search_simple=1&action=process&json=1&page_size=${pageSize}&page=${page}`,
    });
  }
  return feeds;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchOffJson(url, { fetchImpl = fetch, attempt = 0, userAgent } = {}) {
  const response = await fetchImpl(url, {
    headers: {
      "User-Agent": userAgent || "RelayEDI/1.0 (mexican-barcode-harvest; https://github.com/dharm0614/invoice-ocr)",
      Accept: "application/json",
    },
    redirect: "follow",
  });
  if ((response.status === 429 || response.status >= 500) && attempt < 5) {
    await sleep(1500 * (attempt + 1));
    return fetchOffJson(url, { fetchImpl, attempt: attempt + 1, userAgent });
  }
  if (!response.ok) {
    const text = typeof response.text === "function" ? await response.text() : "";
    throw new Error(`OFF ${response.status}: ${String(text).slice(0, 140)}`);
  }
  return response.json();
}

export async function collectMexicanBarcodeRows({
  fetchImpl = fetch,
  feeds = buildMexicoSearchFeeds(),
  delayMs = Number(process.env.MX_BARCODE_DELAY_MS || 80),
  keepRow = (row) => row && (isGs1MexicoGtin(row.upc) || row.weight >= 14),
} = {}) {
  const byUpc = new Map();
  const stats = { feeds: 0, pages: 0, seen: 0, kept: 0, errors: [] };

  for (const feed of feeds) {
    stats.feeds += 1;
    for (let page = 1; page <= feed.maxPages; page += 1) {
      const url = feed.urlForPage(page);
      let json;
      try {
        json = await fetchOffJson(url, { fetchImpl });
      } catch (err) {
        stats.errors.push({ url, error: String(err.message || err) });
        break;
      }
      const products = json?.products || [];
      stats.pages += 1;
      stats.seen += products.length;
      for (const product of products) {
        const row = offProductToRow(product, feed.source);
        if (!keepRow(row)) continue;
        const prev = byUpc.get(row.upc);
        if (!prev || row.weight > prev.weight || row.item_name.length > prev.item_name.length) {
          byUpc.set(row.upc, row);
        }
        stats.kept = byUpc.size;
      }
      if (!products.length) break;
      if (products.length < feed.pageSize) break;
      const count = Number(json.count || 0);
      if (count && page * feed.pageSize >= count) break;
      if (delayMs) await sleep(delayMs);
    }
  }

  return { rows: [...byUpc.values()], stats };
}
