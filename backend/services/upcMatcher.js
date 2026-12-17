import Fuse from "fuse.js";
import { query } from "../lib/db.js";
import { UPC_CACHE_KEY } from "../lib/config.js";
import { cacheDel } from "./cacheService.js";
import { cachedNameAlias, lookupCode, rememberNameAlias } from "./goUpcService.js";
import { findCorrection } from "./userCorrectionService.js";
import { lookupDistributorItemAlias, rememberDistributorItemAlias } from "./distributorItemAliasService.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { extractPrintedBarcode, isValidGtin, looksLikeBarcode, normalizeGtin, stripPrintedBarcode, companyPrefix } from "../lib/gtin.js";
import { expandInvoiceLine } from "../lib/invoiceLineNormalize.js";
import { extractSize, normalizeSizeValue, packagingHint, searchTokens, sizesCompatible, sizeToGrams, sizeToMl } from "./sizeExtractorService.js";
import { matchSizeEquivalent, sizeEquivalentNote } from "./sizeEquivalentService.js";
import { findProductsByAliases } from "./productAliasService.js";
import {
  isVapeProduct,
  isZeroNicotine,
  parseBottleMl,
  parseStatedNicotineMg,
  parseVapeModelCode,
} from "../lib/vapeMeta.js";
import {
  applyAliasRules,
  currentMatchingContext,
  extraNeedlesFromRules,
  loadMatchingContext,
  withMatchingContext,
} from "./matchingRulesService.js";

/** Lower rank wins in Fuse. Distributor catalog beats Go-UPC; user scans sit in between. */
export const SOURCE_RANK = {
  user_correction: 0,
  distributor_catalog: 1,
  seed: 1,
  user_scan: 2,
  go_upc: 2,
  go_upc_cache: 3,
  go_upc_catalog: 4,
  invoice_print: 5,
  generated: 9,
};

/** Confidence 1–10 used when seeding catalog weight. Higher wins in the matcher. */
export const SOURCE_CONFIDENCE = {
  distributor_catalog: 9,
  user_scan: 7,
  go_upc: 5,
};

const FUSE_THRESHOLD = 0.4;
const NEAR_MATCH_MIN_CONFIDENCE = 0.8;
const NEAR_MATCH_LIMIT = 1;

let cachedProducts = null;
let cachedFuse = null;
let cacheLoadedAt = 0;
const CACHE_TTL_MS = 60_000;
const MATCH_CONCURRENCY = Math.max(1, Number(process.env.INVOICE_MATCH_CONCURRENCY) || 8);

async function mapPool(items, limit, fn) {
  const list = items || [];
  const out = new Array(list.length);
  let next = 0;
  async function worker() {
    while (next < list.length) {
      const index = next;
      next += 1;
      out[index] = await fn(list[index], index);
    }
  }
  if (!list.length) return [];
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), list.length) }, () => worker()));
  return out;
}

function toConfidence(fuseScore) {
  if (fuseScore == null) return 0;
  return Math.max(0, Math.min(1, 1 - fuseScore));
}

function looksLikeUpc(value) {
  const trimmed = String(value || "").trim();
  if (/[a-z]/i.test(trimmed)) return false;
  if (!looksLikeBarcode(trimmed)) return false;
  const digits = String(trimmed).replace(/\D/g, "");
  // 8-11 digit supplier SKUs are not barcodes. A real EAN-8 still has a check digit.
  if (digits.length < 12) return isValidGtin(digits);
  return true;
}

function barcodeFromLine(item, originalName) {
  const fromName = extractPrintedBarcode(originalName);
  if (fromName) return fromName;
  const field = item?.upc || item?.barcode || item?.gtin || null;
  if (field && looksLikeUpc(field)) return normalizeGtin(field);
  if (looksLikeUpc(originalName)) return normalizeGtin(originalName);
  return null;
}

function barcodeAliasNames(originalName) {
  const names = [originalName];
  const stripped = stripPrintedBarcode(originalName);
  if (stripped && stripped !== originalName) names.push(stripped);
  return [...new Set(names.filter((name) => String(name || "").trim()))];
}

async function persistPrintedBarcode(originalName, digits, printedSize) {
  if (!digits) return;
  await query(
    `INSERT INTO upc_database (
       upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized
     )
     VALUES ($1,$2,$3,$4,$5,$6,$7,'invoice_print',8,$8)
     ON CONFLICT (upc) DO NOTHING`,
    [
      digits,
      originalName,
      null,
      null,
      null,
      printedSize || extractSize(originalName) || null,
      null,
      normalizeName(originalName),
    ]
  );
  for (const name of barcodeAliasNames(originalName)) {
    await rememberNameAlias(name, digits, "invoice_print");
  }
}

function fromProduct(originalName, product, method, confidence, fuseScore, extra = {}) {
  return {
    original_name: originalName,
    matched_name: product.item_name || product.name,
    upc: product.upc,
    brand: product.brand,
    category: product.category,
    pack_size: product.pack_size,
    description: product.description,
    match_score: fuseScore != null ? Number(fuseScore.toFixed(4)) : Number((1 - confidence).toFixed(4)),
    confidence: Number(confidence.toFixed(4)),
    match_method: method,
    source: product.source || null,
    match_note: extra.note || null,
  };
}

const FUSE_OPTIONS = {
  keys: [
    { name: "haystack", weight: 0.28 },
    { name: "item_name", weight: 0.32 },
    { name: "brand", weight: 0.15 },
    { name: "description", weight: 0.05 },
    { name: "size", weight: 0.2 },
  ],
  threshold: FUSE_THRESHOLD,
  includeScore: true,
  ignoreLocation: true,
};

function cleanCatalogText(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim();
}

function withHaystack(product) {
  const item_name = cleanCatalogText(product.item_name);
  const brand = cleanCatalogText(product.brand);
  const description = cleanCatalogText(product.description);
  const size = cleanCatalogText(product.size);
  const pack_size = cleanCatalogText(product.pack_size);
  return {
    ...product,
    item_name,
    brand,
    description,
    size,
    pack_size,
    haystack: [brand, item_name, size, pack_size, description].filter(Boolean).join(" "),
  };
}

function fuseOver(products, threshold = FUSE_THRESHOLD) {
  return new Fuse(products.map(withHaystack), { ...FUSE_OPTIONS, threshold });
}

async function findDistributorCatalogUpc(digits, distributorIds) {
  if (!distributorIds?.length) return null;
  const padded = digits.padStart(12, "0");
  const stripped = digits.replace(/^0+/, "") || digits;
  try {
    const { rows } = await query(
      `SELECT d.gtin AS upc,
              d.product_name AS item_name,
              NULL::text AS brand,
              d.flavor AS description,
              d.pack_size,
              d.pack_size AS size,
              d.category,
              d.source,
              $4::int AS weight,
              lower(d.product_name) AS name_normalized
       FROM distributor_catalog_items d
       WHERE d.distributor_id = ANY($1::int[])
         AND (d.gtin = $2 OR d.gtin = $3 OR d.gtin = $5)
       ORDER BY d.updated_at DESC
       LIMIT 1`,
      [distributorIds, digits, padded, SOURCE_CONFIDENCE.distributor_catalog * 10, stripped]
    );
    return rows[0] || null;
  } catch {
    return null;
  }
}

async function findByUpc(digits, { distributorIds } = {}) {
  const fromDistributor = await findDistributorCatalogUpc(digits, distributorIds);
  if (fromDistributor) return fromDistributor;
  const padded = digits.padStart(12, "0");
  const stripped = digits.replace(/^0+/, "");
  const { rows } = await query(
    `SELECT upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized
     FROM upc_database
     WHERE source IS DISTINCT FROM 'generated'
       AND COALESCE(validation_status, '') IS DISTINCT FROM 'rejected'
       AND (upc = $1 OR upc = $2 OR upc = $3)
     ORDER BY CASE source
                WHEN 'distributor_catalog' THEN 0
                WHEN 'user_scan' THEN 1
                WHEN 'user_correction' THEN 0
                ELSE 2
              END,
              weight DESC
     LIMIT 5`,
    [digits, padded, stripped || digits]
  );
  return rows[0] || null;
}

const BRAND_ALIASES = {
  jumex: ["jumex", "jmx"],
  jmx: ["jumex", "jmx"],
  jarrito: ["jarrito", "jarritos"],
  jarritos: ["jarrito", "jarritos"],
  electrolit: ["electrolit"],
  electrolito: ["electrolit"],
  aloevine: ["aloevine", "aloe vine"],
  topochico: ["topo chico", "topochico", "topo-chico"],
  topo: ["topo chico", "topochico", "topo-chico"],
  foco: ["foco"],
  boing: ["boing"],
  raptor: ["raptor"],
  vive: ["vive 100", "vive100", "vive"],
  amp: ["amp energy", "amp"],
  volt: ["volt"],
  paketazo: ["paketazo", "paketaxo"],
  paketaxo: ["paketaxo", "paketazo"],
  zanamia: ["zanamia"],
  riccos: ["riccos", "ricco's", "ricco"],
  ricco: ["riccos", "ricco's", "ricco"],
  loty: ["loty"],
  naturas: ["naturas"],
  sidral: ["sidral", "mundet", "sidral mundet"],
  mundet: ["mundet", "sidral", "sidral mundet"],
  senorial: ["senorial", "sangria senorial"],
  sangria: ["sangria senorial", "senorial", "sangria"],
  penafiel: ["penafiel", "pena fiel"],
  mirinda: ["mirinda"],
  squirt: ["squirt"],
  fanta: ["fanta"],
  manzanita: ["manzanita sol", "manzanita"],
  ricolino: ["ricolino"],
  duvalin: ["duvalin", "ricolino"],
  sabritas: ["sabritas"],
  zambos: ["zambos"],
  cheto: ["cheetos", "chetos", "cheto"],
  chetos: ["cheetos", "chetos", "cheto"],
  cheetos: ["cheetos", "chetos", "cheto"],
  taquis: ["takis", "taquis"],
  takis: ["takis", "taquis"],
  tostito: ["tostitos", "tostito"],
  tostitos: ["tostitos", "tostito"],
  frito: ["fritos", "frito"],
  fritos: ["fritos", "frito"],
  crujito: ["crujitos", "crujito"],
  crujitos: ["crujitos", "crujito"],
  churrumas: ["churrumais", "churrumaiz", "churrumas"],
  churrumais: ["churrumais", "churrumaiz", "churrumas"],
  nesquick: ["nesquik", "nesquick"],
  nesquik: ["nesquik", "nesquick"],
  bubbaloo: ["bubbaloo", "adams"],
  adams: ["adams", "bubbaloo"],
  clorets: ["clorets"],
  lucas: ["lucas"],
  barcel: ["barcel"],
  gamesa: ["gamesa"],
  bimbo: ["bimbo"],
  japones: ["japones"],
  botanis: ["botanas", "botanis"],
  milagro: ["el milagro", "milagro"],
  tropical: ["tropical"],
  fresca: ["fresca"],
  cafe: ["cafe bustelo", "bustelo", "cafe"],
  glac: ["glaceau"],
  glaceau: ["glaceau"],
  vitaminwater: ["vitaminwater", "vitamin water"],
  vwtr: ["vitaminwater", "vitamin water"],
  dasani: ["dasani"],
  dsani: ["dasani"],
  smartwater: ["smartwater", "smart water"],
  smwtr: ["smartwater", "smart water"],
  elfbar: ["elf bar", "elfbar", "elf-bar"],
  juul: ["juul"],
  lostmary: ["lost mary", "lostmary", "lost-mary"],
  geekbar: ["geek bar", "geekbar", "geek-bar"],
  geekvape: ["geekvape", "geek vape"],
};

const FLAVOR_ALIASES = {
  mandarina: ["mandarina", "mandarin"],
  tamarindo: ["tamarindo", "tamarind"],
  fresa: ["fresa", "strawberry", "fraise"],
  strawberry: ["strawberry", "fresa", "fraise"],
  fraise: ["fraise", "strawberry", "fresa"],
  durazno: ["durazno", "peach", "peche", "broskev"],
  peach: ["peach", "durazno", "peche", "broskev"],
  peche: ["peche", "peach", "durazno", "broskev"],
  broskev: ["broskev", "peach", "durazno", "peche"],
  pina: ["pina", "pineapple", "ananas", "ананас"],
  pineapple: ["pineapple", "pina", "ananas", "ананас"],
  ananas: ["ananas", "pineapple", "pina", "ананас"],
  coco: ["coco", "coconut", "kokos", "кокос"],
  coconut: ["coconut", "coco", "kokos", "кокос"],
  kokos: ["kokos", "coconut", "coco", "кокос"],
  toronja: ["toronja", "grapefruit"],
  blueberry: ["blueberry", "blue", "mora"],
  blue: ["blue", "blueberry", "mora"],
  mora: ["mora", "blueberry", "blue"],
  azul: ["azul", "blue", "blueberry"],
  quemado: ["quemado", "roasted", "toasted"],
  roasted: ["roasted", "quemado", "toasted"],
  verde: ["verde", "green"],
  green: ["green", "verde"],
  cherry: ["cherry", "cereza"],
  tobacco: ["tobacco", "virginia"],
  virginia: ["virginia", "tobacco"],
  menthol: ["menthol", "mint"],
  mint: ["mint", "menthol"],
  mineral: ["mineral", "mineragua", "sparkling"],
  mineragua: ["mineragua", "mineral", "sparkling"],
  banana: ["banana", "platano", "banane", "банан"],
  platano: ["platano", "banana", "banane", "банан"],
  banane: ["banane", "banana", "platano", "банан"],
  limon: ["limon", "lemon", "lime"],
  lima: ["lima", "lime", "limon"],
  grapefruit: ["grapefruit", "toronja"],
  naranja: ["naranja", "orange", "naranjada"],
  orange: ["orange", "naranja", "naranjada"],
  naranjada: ["naranjada", "naranja", "orange"],
  mango: ["mango", "mangada"],
  mangada: ["mangada", "mango"],
  granada: ["granada", "pomegranate"],
  pomegranate: ["pomegranate", "granada"],
  pinada: ["pinada", "pina", "pineapple", "ananas"],
  picositos: ["picositos", "picosito", "chili", "picante", "spicy"],
  botanero: ["botanero"],
  churrumaiz: ["churrumaiz", "churrumais"],
  churrumais: ["churrumais", "churrumaiz"],
  rancherito: ["rancherito", "rancheritos"],
  rancheritos: ["rancheritos", "rancherito"],
  watermelon: ["watermelon", "sandia"],
  sandia: ["sandia", "watermelon"],
  grape: ["grape", "uva"],
  uva: ["uva", "grape"],
  apple: ["apple", "manzana", "manzanita"],
  manzana: ["manzana", "apple", "manzanita"],
  raspberry: ["raspberry", "razz", "frambuesa"],
  razz: ["razz", "raspberry", "frambuesa"],
  frambuesa: ["frambuesa", "raspberry", "razz"],
  arandano: ["arandano", "cranberry", "blueberry"],
  cranberry: ["cranberry", "arandano"],
  guayaba: ["guayaba", "guava"],
  gueva: ["guava", "guayaba"],
  guava: ["guava", "guayaba"],
  jamaica: ["jamaica", "hibiscus"],
  horchata: ["horchata"],
  ceviche: ["ceviche"],
  pera: ["pera", "pear"],
  pear: ["pear", "pera"],
  picosito: ["picosito", "picositos", "chili", "picante", "spicy"],
  manzanita: ["manzanita", "manzana", "apple"],
  cheto: ["cheto", "chetos", "cheetos"],
  chetos: ["chetos", "cheto", "cheetos"],
  cheetos: ["cheetos", "chetos", "cheto"],
  bolitas: ["bolitas", "bolita", "bola"],
  bola: ["bola", "bolita", "bolitas"],
  frito: ["frito", "fritos"],
  fritos: ["fritos", "frito"],
};

// Invoice color/size nicknames that catalog rows spell as a line name.
const LINE_NICKNAMES = {
  paketaxo: { verde: ["botanero"], green: ["botanero"] },
  paketazo: { verde: ["botanero"], green: ["botanero"] },
};

const FLAVOR_SKIP = new Set([
  "drink",
  "soda",
  "juice",
  "agua",
  "energy",
  "plastic",
  "plastica",
  "bottle",
  "bottles",
  "pet",
  "can",
  "cans",
  "pack",
  "case",
  "btn",
  "btl",
  "nrb",
  "tetra",
  "vidrio",
  "plastico",
  "sabor",
  "bebida",
  "nectar",
  "original",
  "ice",
  "lata",
  "grande",
  "pzas",
  "energetica",
  "mexicano",
  "medio",
  "litro",
  "puffs",
  "puff",
  "disposable",
  "pods",
  "pod",
  "nicotine",
  "vape",
  "device",
  "kit",
  "eliquid",
  "liquid",
  "liquido",
  "liquida",
  "glass",
  "bag",
  "count",
  "nuts",
  "tubo",
  "display",
  "gum",
  "links",
  "beef",
  "jerky",
  "steak",
]);

function expandInvoiceName(name) {
  let expanded = expandInvoiceLine(name)
    .replace(/topochico/gi, "topo chico")
    .replace(/topochig[oa]/gi, "topo chico")
    .replace(/\bjarrito\b/gi, "jarritos")
    .replace(/\belectrolito\b/gi, "electrolit")
    .replace(/vive\s*100%/gi, "vive 100")
    .replace(/\bquemado\b/gi, "roasted")
    .replace(/\bpaketazo\b/gi, "paketaxo")
    .replace(/\belfbar\b/gi, "elf bar")
    .replace(/\blostmary\b/gi, "lost mary")
    .replace(/\bgeekbar\b/gi, "geek bar")
    .replace(/\btamarindo\b/gi, "tamarind")
    .replace(/\bmandarina\b/gi, "mandarin")
    .replace(/\btoronja\b/gi, "grapefruit")
    .replace(/\bfresa\b/gi, "strawberry")
    .replace(/\bfraise\b/gi, "strawberry")
    .replace(/\bdurazno\b/gi, "peach")
    .replace(/\bbroskev\b/gi, "peach")
    .replace(/\bpi[nñ]a\b/gi, "pineapple")
    .replace(/\bananas\b/gi, "pineapple")
    .replace(/\bplatano\b/gi, "banana")
    .replace(/\bbanane\b/gi, "banana")
    .replace(/\bmineragua\b/gi, "mineral")
    .replace(/\bmora\s*-?\s*azul\b/gi, "blueberry")
    .replace(/\bcereza\b/gi, "cherry")
    .replace(/\bguayaba\b/gi, "guava")
    .replace(/\btaquis\b/gi, "takis")
    .replace(/\bnesquick\b/gi, "nesquik")
    .replace(/\bchurrumas\b/gi, "churrumais")
    .replace(/\bchetos?\b/gi, "cheetos")
    .replace(/\bjmx\b/gi, "jumex")
    .replace(/\btostitos?\b/gi, "tostitos")
    .replace(/\bfritos?\b/gi, "fritos")
    .replace(/\bcrujitos?\b/gi, "crujitos");
  const rules = currentMatchingContext()?.rules;
  if (rules?.length) expanded = applyAliasRules(expanded, rules);
  return expanded;
}

function brandNeedles(tokens) {
  const first = tokens[0] || "";
  let needles;
  if (first === "topo" && tokens[1] === "chico") needles = BRAND_ALIASES.topo;
  else if (first === "vive") needles = BRAND_ALIASES.vive;
  else if (first === "cafe" && tokens[1] === "bustelo") needles = BRAND_ALIASES.cafe;
  else if (first === "glaceau" || first === "glac") needles = BRAND_ALIASES.glaceau;
  else if (first === "vitaminwater" || first === "vwtr") needles = BRAND_ALIASES.vitaminwater;
  else if (first === "dasani" || first === "dsani") needles = BRAND_ALIASES.dasani;
  else if (first === "paketazo" || first === "paketaxo") needles = BRAND_ALIASES.paketazo;
  else if (first === "elf" && tokens[1] === "bar") needles = BRAND_ALIASES.elfbar;
  else if (first === "lost" && tokens[1] === "mary") needles = BRAND_ALIASES.lostmary;
  else if (first === "geek" && tokens[1] === "bar") needles = BRAND_ALIASES.geekbar;
  else needles = BRAND_ALIASES[first] || (first ? [first] : []);
  const brandMap = currentMatchingContext()?.brandMap || {};
  const extra = [];
  for (const token of [first, ...needles, ...(tokens || [])]) {
    const aliases = brandMap[foldText(token)];
    if (!aliases) continue;
    for (const alias of aliases) {
      const compact = foldText(alias).replace(/\s+/g, "");
      // Short stems (aloe, amp) are aliases, not catalog detectors.
      if (compact.length <= 4 && !String(alias).includes(" ")) continue;
      extra.push(alias);
    }
  }
  return [...new Set([...needles, ...extra].filter(Boolean))];
}

const BRAND_FILLER = new Set([
  "mexican",
  "mexicana",
  "mexicano",
  "sodas",
  "soda",
  "bebidas",
  "bebida",
  "jugo",
  "jugos",
  "nectar",
  "nectares",
  "refresco",
  "refrescos",
  "tortilla",
  "tortillas",
]);
const PACKAGING_FILLER = new Set(["plastic", "pet", "btn", "btl", "nrb", "nrbt", "glass", "nr"]);

const FRUIT_TOKENS = new Set([
  "mango",
  "naranja",
  "orange",
  "fresa",
  "strawberry",
  "fraise",
  "durazno",
  "peach",
  "peche",
  "broskev",
  "pina",
  "pineapple",
  "ananas",
  "ананас",
  "coco",
  "coconut",
  "kokos",
  "кокос",
  "banana",
  "platano",
  "banane",
  "банан",
  "toronja",
  "grapefruit",
  "mandarina",
  "mandarin",
  "tamarindo",
  "tamarind",
  "lima",
  "limon",
  "lime",
  "lemon",
  "cherry",
  "cereza",
  "blueberry",
  "mora",
  "uva",
  "grape",
  "manzana",
  "apple",
  "guayaba",
  "guava",
  "watermelon",
  "sandia",
  "raspberry",
  "frambuesa",
  "arandano",
  "cranberry",
]);

function productTokens(originalName) {
  const tokens = searchTokens(expandInvoiceName(originalName)).filter((token) => !/\d/.test(token));
  let start = 0;
  while (start < tokens.length && (BRAND_FILLER.has(tokens[start]) || PACKAGING_FILLER.has(tokens[start]))) start += 1;
  return tokens.slice(start);
}

const VOLUME_LINE_CODES = new Set([
  "200",
  "237",
  "250",
  "330",
  "335",
  "355",
  "370",
  "413",
  "450",
  "473",
  "475",
  "500",
  "520",
  "600",
  "625",
  "750",
  "946",
  "960",
]);

function lineCodes(originalName) {
  const raw = expandInvoiceName(originalName);
  const out = [];
  for (const match of raw.matchAll(/\b(\d{3})\b/g)) {
    const code = match[1];
    if (VOLUME_LINE_CODES.has(code)) continue;
    const after = raw.slice(match.index + code.length, match.index + code.length + 8).toLowerCase();
    if (/^\s*(ml|oz|fl|l\b|lt|g\b|gr|kg|bag|count|pc|pcs|pzas|ct)\b/.test(after)) continue;
    out.push(code);
  }
  return [...new Set(out)];
}

function aliasSet(token) {
  const extra = currentMatchingContext()?.flavorMap?.[token] || [];
  return new Set([...(FLAVOR_ALIASES[token] || [token]), ...extra]);
}

function isAliasOf(token, seen) {
  const aliases = aliasSet(token);
  return seen.some((prior) => aliasSet(prior).has(token) || aliases.has(prior));
}

function nicknameFlavors(brand, tokens) {
  const nick = LINE_NICKNAMES[brand] || {};
  const out = [];
  for (const token of tokens) {
    const mapped = nick[token] || [token];
    for (const item of mapped) {
      if (!out.includes(item)) out.push(item);
    }
  }
  return out;
}

function searchNameFor(originalName) {
  const raw = productTokens(originalName);
  let brand = raw[0] || "";
  let rest = raw.slice(1);
  if (!brand) return String(originalName || "").trim();
  if (brand === "topo" && rest[0] === "chico") {
    brand = "topo chico";
    rest = rest.slice(1);
  }
  if (brand === "vive" && (rest.includes("verde") || rest.includes("green"))) return "vive original";
  if (brand === "cafe" && rest[0] === "bustelo") return "cafe bustelo";
  if (brand === "glac") brand = "glaceau";
  if (brand === "vwtr") brand = "vitaminwater";
  if (brand === "dsani") brand = "dasani";
  if (brand === "smwtr" || brand === "smtwtr") brand = "smartwater";
  rest = nicknameFlavors(brand, rest);
  const flavors = [];
  for (const token of rest) {
    if (FLAVOR_SKIP.has(token) || token.length < 3) continue;
    if (isAliasOf(token, flavors)) continue;
    const distinctive = Boolean(FLAVOR_ALIASES[token]) || flavors.length === 0;
    if (!distinctive) continue;
    flavors.push(token);
    if (flavors.length >= 2) break;
  }
  return [brand, ...lineCodes(originalName), ...flavors].join(" ");
}

function fuseQueryFor(originalName, printedSize) {
  const base = searchNameFor(originalName);
  const extras = [];
  for (const token of base.split(/\s+/)) {
    const alt = (FLAVOR_ALIASES[token] || []).find((alias) => alias !== token && /^[a-z]+$/i.test(alias));
    if (alt && !base.split(/\s+/).includes(alt) && !extras.includes(alt)) extras.push(alt);
  }
  const query = extras.length ? `${base} ${extras.join(" ")}` : base;
  return printedSize ? `${query} ${printedSize}` : query;
}

function fruitFamily(token) {
  return new Set(FLAVOR_ALIASES[token] || [token]);
}

function splitGluedFlavors(hay) {
  return foldText(hay)
    .replace(/mora\s*-?\s*azul/g, " blueberry mora azul ")
    .replace(/fresabanan[aoe]?/g, " strawberry banana ")
    .replace(/strawberrybanana/g, " strawberry banana ")
    .replace(/fraisebanane/g, " strawberry banana ")
    .replace(/cocopin[ae]?/g, " coconut pineapple ")
    .replace(/coconutpineapple/g, " coconut pineapple ")
    .replace(/peachmango|mangopeach/g, " peach mango ");
}

function catalogFlavorHay(product) {
  // Titles and pack size only. Marketing descriptions list every flavor in the line
  // and would fail fruit-conflict checks for a single-flavor invoice.
  return splitGluedFlavors(`${product?.item_name || ""} ${product?.brand || ""} ${product?.size || ""} ${product?.pack_size || ""} ${product?.flavor || ""}`)
    .replace(/кокосов[а-я]*/g, " coconut ")
    .replace(/ананасов[а-я]*/g, " pineapple ")
    .replace(/банан[а-я]*/g, " banana ")
    .replace(/клубник[а-я]*/g, " strawberry ");
}

function flavorFits(originalName, product) {
  if (!mixFits(originalName, product)) return false;
  const tokens = productTokens(originalName);
  // "Geek Bar Pulse Watermelon" must require watermelon, not the brand word "bar".
  const brandWords = new Set(
    brandNeedles(tokens)
      .flatMap((needle) => foldText(needle).split(/\s+/))
      .filter(Boolean)
  );
  let flavors = tokens.filter(
    (token, index) => index > 0 && token.length >= 3 && !FLAVOR_SKIP.has(token) && !brandWords.has(token)
  );
  flavors = nicknameFlavors(tokens[0] || "", flavors);
  const hay = catalogFlavorHay(product);
  let required = [];
  if (tokens[0] === "vive" && (flavors.includes("verde") || flavors.includes("green"))) {
    required = ["original"];
  } else {
    for (const flavor of flavors) {
      if (isAliasOf(flavor, required)) continue;
      if (required.length && !FLAVOR_ALIASES[flavor]) continue;
      required.push(flavor);
      if (required.length >= 2) break;
    }
  }
  for (const flavor of required) {
    const aliases = FLAVOR_ALIASES[flavor] || [flavor];
    if (!aliases.some((alias) => containsToken(hay, alias))) return false;
  }
  for (const code of lineCodes(originalName)) {
    if (!containsToken(hay, code) && !hay.includes(code)) return false;
  }
  const invoiceFruit = new Set();
  for (const flavor of required) {
    if (!FRUIT_TOKENS.has(flavor)) continue;
    for (const alias of fruitFamily(flavor)) invoiceFruit.add(alias);
  }
  const invBlob = foldText(expandInvoiceName(originalName));
  const invoiceHasFruit = tokens.some((token) => FRUIT_TOKENS.has(token));
  const plainMineral = !invoiceHasFruit && /\b(agua\s+)?mineral\b|\bmineragua\b/.test(invBlob);
  const wantsOriginal = tokens.includes("original") && !invoiceHasFruit;
  if (!invoiceFruit.size) {
    if (plainMineral && /\bsabor(izada|izado)?\b|\bflavou?red\b/.test(hay)) {
      return false;
    }
    if ((plainMineral || wantsOriginal) && catalogHasExtraFlavor(hay, invoiceFruit)) {
      return false;
    }
    return true;
  }
  if (catalogHasConflictingFruit(hay, invoiceFruit)) return false;
  return true;
}

const SAVORY_FLAVORS = new Set(["jalapeno", "jalapeño", "teriyaki", "pepperoni"]);

function catalogHasConflictingFruit(hay, invoiceFruit) {
  for (const fruit of FRUIT_TOKENS) {
    if (invoiceFruit.has(fruit)) continue;
    if (!containsToken(hay, fruit)) continue;
    const overlap = [...fruitFamily(fruit)].some((alias) => invoiceFruit.has(alias));
    if (!overlap) return true;
  }
  return false;
}

function catalogHasExtraFlavor(hay, invoiceFruit) {
  if (catalogHasConflictingFruit(hay, invoiceFruit)) return true;
  for (const flavor of SAVORY_FLAVORS) {
    if (containsToken(hay, flavor)) return true;
  }
  return false;
}

function packagingFits(originalName, product) {
  if (packagingHint(originalName) !== "can") return true;
  const catalog = catalogSize(product);
  const printed = extractSize(originalName);
  // 16.9oz lata is the same pack as 500ml, even when the catalog row says ml.
  if (printed && catalog && sizesCompatible(printed, catalog) > 0) return true;
  if (!catalog) return false;
  const hay = foldText(`${product?.item_name || ""} ${product?.size || ""} ${product?.pack_size || ""}`);
  if (/\blata\b|\blatas\b|\bcan\b|\bcans\b|\boz\b/.test(hay)) return true;
  const ml = sizeToMl(catalog);
  return Boolean(ml && ml <= 400);
}

function brandPrefixPatterns(needle) {
  if (needle.includes(" ")) return [`${needle}%`];
  // Avoid volt% → Voltaren, amp% → Amper, blue% → blueberry juice, etc.
  if (needle.length <= 4) return [needle, `${needle} %`, `${needle}-%`];
  return [`${needle}%`];
}

function foldText(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function containsToken(haystack, token) {
  const needle = foldText(token);
  if (!needle) return false;
  const hay = foldText(haystack);
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:[^a-z0-9]|$)`).test(hay);
}

function foldSql(column) {
  return `translate(lower(COALESCE(${column}, '')), 'áàäéèëíìïóòöúùüñÁÀÄÉÈËÍÌÏÓÒÖÚÙÜÑ', 'aaaeeeiiiooouuunAAAEEEIIIOOOUUUN')`;
}

function sizeLikeNeedles(printed) {
  const n = normalizeSizeValue(printed);
  const out = new Set();
  function add(value) {
    const text = String(value || "").trim();
    if (text) out.add(`%${text.toLowerCase()}%`);
  }
  add(n);
  add(printed);
  if (n) {
    add(n.replace(/oz$/i, " oz"));
    add(n.replace(/ml$/i, " ml"));
    add(n.replace(/L$/i, " L"));
  }
  const ml = sizeToMl(n || printed);
  if (ml) {
    add(`${Math.round(ml)}ml`);
    add(`${Math.round(ml)} ml`);
    const oz = Math.round((ml / 29.5735) * 10) / 10;
    add(`${oz}oz`);
    add(`${oz} oz`);
  }
  return [...out];
}

function mergeByUpc(rows) {
  const map = new Map();
  for (const row of rows || []) {
    const upc = String(row?.upc || "").trim();
    if (!upc || map.has(upc)) continue;
    map.set(upc, row);
  }
  return [...map.values()];
}

const PREFIX_EXPAND_MAX = 80;
const PREFIX_MIN_BRAND_HITS = 2;

async function expandCompanyPrefix(brandRows, originalName) {
  const brandToken = (brandNeedles(productTokens(originalName))[0] || "").replace(/\s+/g, "");
  // Short tokens (amp, volt) sit on giant manufacturer prefixes (PepsiCo).
  if (brandToken.length <= 3) return brandRows || [];
  const printedSize = extractSize(originalName);
  // Only expand when the printed size is missing from brand-named rows.
  // That is how Aloevine 1.5L was hiding under a flavor brand field.
  // Expanding Pepsi/Coke prefixes otherwise pins unrelated sibling SKUs.
  if (!printedSize) return brandRows || [];
  const hasSizedBrandHit = (brandRows || []).some((row) => {
    const named = { ...row, same_company: false };
    if (!brandFits(originalName, named) || !flavorFits(originalName, named) || !packagingFits(originalName, named)) {
      return false;
    }
    return sizeAffinity(printedSize, row) > 0;
  });
  if (hasSizedBrandHit) return brandRows || [];
  const hits = new Map();
  for (const row of brandRows || []) {
    if (!brandFits(originalName, { ...row, same_company: false })) continue;
    const prefix = companyPrefix(row.upc);
    if (!prefix || prefix.length < 7) continue;
    hits.set(prefix, (hits.get(prefix) || 0) + 1);
  }
  const extra = [];
  for (const [prefix, count] of hits) {
    if (count < PREFIX_MIN_BRAND_HITS) continue;
    const { rows } = await query(
      `SELECT upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized
       FROM upc_database
       WHERE source NOT IN ('generated', 'user_correction')
         AND COALESCE(validation_status, '') IS DISTINCT FROM 'rejected'
         AND upc LIKE ANY($1::text[])
       ORDER BY weight DESC
       LIMIT $2`,
      [[`${prefix}%`, `0${prefix}%`], PREFIX_EXPAND_MAX + 1]
    );
    if (rows.length > PREFIX_EXPAND_MAX) continue;
    for (const row of rows) {
      extra.push({ ...row, same_company: !brandFits(originalName, { ...row, same_company: false }) });
    }
  }
  return mergeByUpc([...(brandRows || []), ...extra]);
}

async function catalogCandidates(originalName) {
  const expanded = expandInvoiceName(originalName);
  const tokens = productTokens(originalName).slice(0, 6);
  const needles = brandNeedles(tokens);
  const brand = needles[0] || tokens[0] || expanded.slice(0, 12).toLowerCase();
  if (!brand) return [];
  const brandLikes = [...new Set([
    ...(needles.length ? needles : [brand]),
    ...extraNeedlesFromRules(originalName, currentMatchingContext()?.rules),
  ])].map((needle) =>
    foldText(needle).replace(/[^a-z0-9]+/g, " ").trim()
  ).filter(Boolean);
  const brandPrefix = brandLikes.flatMap((needle) => brandPrefixPatterns(needle));
  const itemPrefix = brandLikes.flatMap((needle) => [`${needle} %`, needle, `${needle},%`]);
  const itemWord = brandLikes.flatMap((needle) => [`${needle} %`, needle, `% ${needle} %`, `% ${needle}`, `% ${needle},%`]);
  const foldedItem = foldSql("item_name");
  const foldedBrand = foldSql("brand");
  const brandSqlFast = `(lower(brand) LIKE ANY($1::text[]) OR lower(item_name) LIKE ANY($1::text[]) OR lower(item_name) LIKE ANY($2::text[]) OR COALESCE(name_normalized, '') LIKE ANY($1::text[]) OR lower(COALESCE(description, '')) LIKE ANY($1::text[]))`;
  const brandSqlFolded = `(${foldedBrand} LIKE ANY($1::text[]) OR ${foldedItem} LIKE ANY($1::text[]) OR ${foldedItem} LIKE ANY($2::text[]))`;
  const selectSql = `SELECT upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized
     FROM upc_database
     WHERE source NOT IN ('generated', 'user_correction')
       AND COALESCE(validation_status, '') IS DISTINCT FROM 'rejected'`;
  let { rows } = await query(
    `${selectSql}
       AND ${brandSqlFast}
     ORDER BY weight DESC
     LIMIT 800`,
    [brandPrefix, itemPrefix]
  );
  if (!rows.length) {
    ({ rows } = await query(
      `${selectSql}
         AND (
           name_normalized LIKE ANY($1::text[])
           OR lower(brand) LIKE ANY($1::text[])
           OR lower(item_name) LIKE ANY($1::text[])
         )
       ORDER BY weight DESC
       LIMIT 800`,
      [brandPrefix]
    ));
  }
  if (!rows.length && /[^\u0000-\u007f]/.test(originalName)) {
    ({ rows } = await query(
      `${selectSql}
         AND ${brandSqlFolded}
       ORDER BY weight DESC
       LIMIT 800`,
      [brandPrefix, itemWord]
    ));
  }
  const aliased = await findProductsByAliases(originalName).catch(() => []);
  rows = mergeByUpc([...rows, ...aliased]);
  rows = rows.filter((row) => brandFits(originalName, row));
  rows = await expandCompanyPrefix(rows, originalName);
  const printedSize = extractSize(originalName);
  const hasCompatibleSize =
    printedSize &&
    rows.some((row) => {
      const catalog = catalogSize(row);
      return catalog && sizesCompatible(printedSize, catalog) > 0;
    });
  const sizeNeedles = printedSize && !hasCompatibleSize ? sizeLikeNeedles(printedSize) : [];
  if (sizeNeedles.length) {
    const sized = await query(
      `${selectSql}
         AND ${brandSqlFast}
         AND (
           lower(COALESCE(size, '')) LIKE ANY($3::text[])
           OR lower(COALESCE(pack_size, '')) LIKE ANY($3::text[])
           OR lower(item_name) LIKE ANY($3::text[])
         )
       ORDER BY weight DESC
       LIMIT 200`,
      [brandPrefix, itemPrefix, sizeNeedles]
    );
    rows = mergeByUpc([...sized.rows.filter((row) => brandFits(originalName, row)), ...rows]);
  }
  const itemContains = brandLikes
    .filter((needle) => needle.replace(/\s+/g, "").length >= 5)
    .flatMap((needle) => [`% ${needle} %`, `% ${needle}`]);
  if (
    itemContains.length &&
    printedSize &&
    !rows.some(
      (row) =>
        sizeAffinity(printedSize, row) > 0 &&
        flavorFits(originalName, row) &&
        brandFits(originalName, row)
    )
  ) {
    const extra = await query(
      `${selectSql}
         AND lower(item_name) LIKE ANY($1::text[])
       ORDER BY weight DESC
       LIMIT 200`,
      [itemContains]
    );
    rows = mergeByUpc([...extra.rows.filter((row) => brandFits(originalName, row)), ...rows]);
  }
  return rows;
}

async function loadProducts() {
  const now = Date.now();
  if (cachedProducts && now - cacheLoadedAt < CACHE_TTL_MS) {
    return { products: cachedProducts, fuse: cachedFuse };
  }
  const { rows } = await query(
    `SELECT upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized
     FROM upc_database
     WHERE source NOT IN ('generated', 'user_correction')
       AND COALESCE(validation_status, '') IS DISTINCT FROM 'rejected'
     ORDER BY weight DESC
     LIMIT 25000`
  );
  cachedProducts = rows;
  cachedFuse = fuseOver(rows);
  cacheLoadedAt = now;
  return { products: cachedProducts, fuse: cachedFuse };
}

function substringMatch(products, searchName, printedSize, originalName = "") {
  const needle = searchName.toLowerCase().trim();
  if (!needle) return null;
  const tokens = searchTokens(needle).filter((token) => !/\d/.test(token) && !FLAVOR_SKIP.has(token));
  const brandToken = tokens[0] || needle.split(/\s+/).filter((t) => t.length > 2)[0] || "";
  let best = null;
  let bestScore = -1;
  for (const product of products) {
    if (product.source === "generated" || product.source === "user_correction") continue;
    if (originalName && (!flavorFits(originalName, product) || !packagingFits(originalName, product) || !brandFits(originalName, product) || tooGeneric(originalName, product))) continue;
    if (originalName && !vapeSpecFits(originalName, product)) continue;
    const affinity = printedSize ? sizeAffinity(printedSize, product) : 0;
    if (printedSize && affinity < 0) continue;
    const nameHay = catalogFlavorHay({ item_name: product.item_name, brand: product.brand });
    const brandHay = foldText(product.brand || "");
    const haystack = [nameHay, brandHay, catalogFlavorHay(product), String(product.size || "").toLowerCase()].join(" ");
    if (!originalName && brandToken && !containsToken(nameHay, brandToken) && !containsToken(brandHay, brandToken)) continue;
    if (nameHay.includes(needle) || haystack.includes(needle)) {
      const exact = { product, confidence: 0.82, match_score: 0.18 };
      if (!printedSize || affinity > 0) return exact;
    }
    const nameHits = tokens.filter((token) => {
      const aliases = FLAVOR_ALIASES[token] || [token];
      return aliases.some((alias) => containsToken(nameHay, alias) || containsToken(brandHay, alias) || nameHay.includes(alias) || brandHay.includes(alias));
    }).length;
    const hits = tokens.filter((token) => {
      const aliases = FLAVOR_ALIASES[token] || [token];
      return aliases.some((alias) => haystack.includes(alias));
    }).length;
    if (tokens.length > 0) {
      const ratio = hits / tokens.length;
      const nameRatio = nameHits / tokens.length;
      if (nameHits < 1) continue;
      const weighted =
        nameRatio * 1.4 + ratio * 0.3 + Math.min(0.15, Number(product.weight || 1) / 1000) + affinity * 0.25;
      if (nameRatio >= 0.4 && weighted > bestScore) {
        bestScore = weighted;
        best = {
          product,
          confidence: Number((0.5 + nameRatio * 0.35).toFixed(4)),
          match_score: Number((1 - (0.5 + nameRatio * 0.35)).toFixed(4)),
        };
      }
    }
  }
  return best;
}

function brandFits(originalName, product) {
  const tokens = brandNeedles(productTokens(originalName));
  if (!tokens.length) return true;
  const hay = foldText(`${product?.item_name || ""} ${product?.brand || ""} ${product?.description || ""}`);
  if (tokens.some((token) => containsToken(hay, token))) return true;
  if (!product?.same_company) return false;
  // GTIN-prefix siblings of "Aloevine Organics" lemonade are not the Aloevine
  // drink. Other prefix siblings (Boing/Pascual, Aloevine brand=Pineapple) stay.
  const catalogBrand = foldText(product.brand || "");
  if (/\borganics\b/.test(catalogBrand) && !/aloevine/.test(catalogBrand) && !/aloevine/.test(hay)) {
    return false;
  }
  return true;
}

/**
 * A vape line may only match a row with the same device model code and the same
 * nicotine/zero-nicotine status. Elf Bar BC5000 is not Elf Bar BM600, and a
 * zero-nicotine SKU is a different barcode than the nicotine version.
 */
function vapeSpecFits(originalName, product) {
  const catalogBlob = `${product?.item_name || ""} ${product?.brand || ""} ${product?.size || ""} ${product?.pack_size || ""} ${product?.description || ""}`;
  const lineIsVape = isVapeProduct({ item_name: originalName, category: "Vapes" });
  const catalogIsVape =
    /^vapes?$/i.test(String(product?.category || "").trim()) || isVapeProduct({ ...product, category: "Vapes" });
  if (!lineIsVape && !catalogIsVape) return true;

  const lineModel = parseVapeModelCode(originalName);
  const catalogModel = parseVapeModelCode(catalogBlob);
  if (lineModel && catalogModel && lineModel !== catalogModel) return false;

  if (isZeroNicotine(catalogBlob) !== isZeroNicotine(originalName)) return false;

  const lineNicotine = parseStatedNicotineMg(originalName);
  const catalogNicotine = parseStatedNicotineMg(catalogBlob);
  if (lineNicotine != null && catalogNicotine != null && lineNicotine !== catalogNicotine) return false;

  const lineMl = parseBottleMl(originalName);
  const catalogMl = parseBottleMl(catalogBlob);
  if (lineMl != null && catalogMl != null && Math.abs(lineMl - catalogMl) > 0.05) return false;

  return true;
}

const SECTION_HEADERS = new Set([
  "abarrotes",
  "dulceria",
  "sodas",
  "bebidas",
  "botanas",
  "snacks",
  "lacteos",
  "cremeria",
  "tortillas",
  "dsd",
  "japones",
  "mexicangroceries",
]);

function isSectionHeader(name) {
  const n = foldText(name).replace(/[^a-z0-9]+/g, "");
  return SECTION_HEADERS.has(n);
}

function tooGeneric(originalName, product) {
  if (isSectionHeader(originalName)) return true;
  const brand = productTokens(originalName)[0] || "";
  const name = String(product?.item_name || "").trim().toLowerCase();
  if (["cola", "soda", "juice", "agua", "water"].includes(brand) && /^(cola|soda|juice|water|agua)$/i.test(name)) {
    return true;
  }
  return false;
}

function mixFits(originalName, product) {
  const hay = catalogFlavorHay(product);
  const inv = foldText(expandInvoiceName(originalName));
  const catalogMix = /\b(mezcla|surtid[oa]|variety|assort|party\s*bowl)\b/.test(hay);
  const invoiceMix = /\b(mezcla|surtid[oa]|variety|mix|assort|party)\b/.test(inv);
  if (catalogMix && !invoiceMix) return false;
  return true;
}

function mexicoBoost(originalName, product) {
  if (!/mexic/i.test(originalName || "")) return 0;
  const upc = String(product?.upc || "").replace(/^0+/, "");
  if (upc.startsWith("750")) return 0.22;
  return 0;
}

function printedAllowsUnsizedCatalog(printedSize) {
  const ml = sizeToMl(printedSize);
  if (ml == null) return true;
  // 1L+ family packs must hit a sized catalog row, not a blank-size SKU.
  return ml < 1000;
}

function isSnackBagSize(printedSize) {
  const grams = sizeToGrams(printedSize);
  if (grams == null || grams < 20 || grams > 300) return false;
  const ml = sizeToMl(printedSize);
  // 16.9oz soda is ~500ml. Chip bags like 5.46oz sit well below that.
  if (ml != null && ml >= 200) return false;
  return true;
}

function unknownSizeFallback(products, printedSize, originalName) {
  if (!printedSize || !products.length) return null;
  const brandTokens = brandNeedles(productTokens(originalName));
  const matches = products.filter((product) => {
    if (!flavorFits(originalName, product) || !packagingFits(originalName, product) || !brandFits(originalName, product)) return false;
    if (!vapeSpecFits(originalName, product)) return false;
    if (!brandTokens.length) return false;
    return true;
  });
  const compatible = matches.filter((product) => {
    const catalog = catalogSize(product);
    return catalog && sizesCompatible(printedSize, catalog) > 0;
  });
  if (compatible.length) {
    compatible.sort((a, b) => Number(b.weight || 0) - Number(a.weight || 0));
    return compatible[0];
  }
  const conflicting = matches.filter((product) => {
    const catalog = catalogSize(product);
    return catalog && sizesCompatible(printedSize, catalog) < 0;
  });
  // Volume conflicts (11.3oz vs 16.9oz) must not fall through to an unsized
  // SKU. Snack bags printed in grams or chip-bag ounces (5.46oz ≈ 155g) often
  // have empty OFF sizes plus one mix-bag sibling; still use the unsized row.
  if (conflicting.length && !isSnackBagSize(printedSize)) return null;
  if (!printedAllowsUnsizedCatalog(printedSize)) return null;
  const unsized = matches.filter((product) => !catalogSize(product));
  if (!unsized.length) return null;
  unsized.sort((a, b) => Number(b.weight || 0) - Number(a.weight || 0));
  return unsized[0];
}

async function sizeEquivalentFallback(products, printedSize, originalName) {
  if (!printedSize || !products.length) return null;
  const grouped = new Map();
  for (const product of products) {
    if (!flavorFits(originalName, product) || !brandFits(originalName, product) || !packagingFits(originalName, product)) {
      continue;
    }
    if (!vapeSpecFits(originalName, product)) continue;
    if (tooGeneric(originalName, product)) continue;
    const catalog = catalogSize(product);
    if (!catalog) continue;
    const key = String(catalog).toLowerCase();
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(product);
  }
  let checked = 0;
  for (const [sizeKey, rows] of grouped) {
    if (checked >= 12) break;
    checked += 1;
    const sampleSize = catalogSize(rows[0]);
    const equivalent = await matchSizeEquivalent(printedSize, sampleSize);
    if (!equivalent) continue;
    rows.sort((a, b) => Number(b.weight || 0) - Number(a.weight || 0));
    return { product: rows[0], catalogSize: sampleSize || sizeKey };
  }
  return null;
}

function emptyMatch(originalName, candidates = []) {
  return {
    original_name: originalName,
    matched_name: null,
    upc: null,
    brand: null,
    category: null,
    pack_size: null,
    description: null,
    match_score: 1,
    confidence: 0,
    match_method: "none",
    match_note: null,
    candidates,
  };
}

function catalogSize(product) {
  return (
    normalizeSizeValue(product?.size) ||
    extractSize(product?.item_name) ||
    extractSize(product?.pack_size) ||
    null
  );
}

function withSizeEquivalentTag(match, printedSize, product) {
  const catalog = catalogSize(product);
  if (!printedSize || !catalog || !match?.upc) return match;
  const printed = String(normalizeSizeValue(printedSize) || printedSize).toLowerCase().replace(/\s+/g, "");
  const stored = String(normalizeSizeValue(catalog) || catalog).toLowerCase().replace(/\s+/g, "");
  if (!printed || !stored || printed === stored) return match;
  if (sizesCompatible(printedSize, catalog) <= 0) return match;
  return {
    ...match,
    match_method: "size_equivalent",
    match_note: sizeEquivalentNote(catalog),
  };
}

function candidateNote(printedSize, product) {
  const catalog = catalogSize(product);
  if (printedSize && catalog && sizesCompatible(printedSize, catalog) < 0) {
    return `Catalog size is ${catalog}, invoice says ${printedSize}`;
  }
  return null;
}

export function suggestCandidates({
  fuseResults = [],
  products = [],
  printedSize,
  originalName,
  limit = NEAR_MATCH_LIMIT,
  minConfidence = NEAR_MATCH_MIN_CONFIDENCE,
} = {}) {
  const pooled = [];
  for (const result of fuseResults) {
    if (!result?.item) continue;
    if (originalName && (!flavorFits(originalName, result.item) || tooGeneric(originalName, result.item))) {
      continue;
    }
    pooled.push({ item: result.item, score: result.score ?? 0.5 });
  }
  for (const product of products) {
    if (!product) continue;
    if (originalName && (!flavorFits(originalName, product) || tooGeneric(originalName, product))) {
      continue;
    }
    pooled.push({ item: product, score: 0.58 });
  }
  pooled.sort((a, b) => {
    const aAff = sizeAffinity(printedSize, a.item);
    const bAff = sizeAffinity(printedSize, b.item);
    const aRank = (a.score ?? 1) - (aAff > 0 ? 0.12 : 0) - (aAff === 0 && printedSize ? 0.02 : 0);
    const bRank = (b.score ?? 1) - (bAff > 0 ? 0.12 : 0) - (bAff === 0 && printedSize ? 0.02 : 0);
    return aRank - bRank;
  });
  const out = [];
  const seen = new Set();
  for (const row of pooled) {
    const upc = String(row.item.upc || "").trim();
    if (!upc || seen.has(upc)) continue;
    const confidence = Number(toConfidence(row.score).toFixed(4));
    if (confidence < minConfidence) continue;
    seen.add(upc);
    out.push({
      upc,
      item_name: row.item.item_name || row.item.matched_name || null,
      brand: row.item.brand || null,
      size: catalogSize(row.item),
      confidence,
      note: candidateNote(printedSize, row.item),
    });
    if (out.length >= limit) break;
  }
  return out;
}

function sizeAffinity(printed, product) {
  if (!printed) return 0;
  const catalog = catalogSize(product);
  if (!catalog) return 0;
  return sizesCompatible(printed, catalog);
}

function packGrams(product) {
  const blob = `${product?.pack_size || ""} ${product?.size || ""} ${product?.item_name || ""}`;
  const match = blob.match(/(\d+(?:\.\d+)?)\s*g\b/i);
  return match ? Number(match[1]) : null;
}

function bagSizeBoost(originalName, product) {
  if (!/\b(grande|big|xl)\b/i.test(originalName || "")) return 0;
  const grams = packGrams(product);
  if (grams == null) return 0;
  if (grams >= 200) return 0.08;
  if (grams < 80) return -0.04;
  return 0;
}

function pickFuse(results, printedSize, originalName = "") {
  const usable = results.filter(
    (result) =>
      brandFits(originalName, result.item) &&
      flavorFits(originalName, result.item) &&
      packagingFits(originalName, result.item) &&
      vapeSpecFits(originalName, result.item) &&
      !tooGeneric(originalName, result.item)
  );
  if (!usable.length) return null;
  const ranked = usable.map((result) => {
    const weightBonus = Math.min(0.12, Number(result.item.weight || 1) / 1000);
    const sourcePenalty = (SOURCE_RANK[result.item.source] ?? 5) * 0.01;
    const affinity = sizeAffinity(printedSize, result.item);
    const sizeBonus = affinity * 0.12;
    const mx = mexicoBoost(originalName, result.item);
    const bag = bagSizeBoost(originalName, result.item);
    return { result, affinity, rank: (result.score ?? 1) - weightBonus + sourcePenalty - sizeBonus - mx - bag };
  });
  ranked.sort((a, b) => a.rank - b.rank);
  if (!printedSize) return ranked[0].result;
  const sized = ranked.find((row) => row.affinity > 0);
  // Unsized Fuse hits are not assigned here. unknownSizeFallback can still
  // pick a sized row from the brand pool, or an unsized row when none exist.
  return sized ? sized.result : null;
}

async function remoteFallback(item, originalName) {
  const candidate = barcodeFromLine(item, originalName);
  if (candidate) {
    const product = await lookupCode(candidate, { queryName: originalName });
    if (product) return fromProduct(originalName, product, "go_upc", 0.92, 0.08);
  }

  const cached = await cachedNameAlias(originalName);
  if (cached?.upc) {
    const product = await lookupCode(cached.upc, { queryName: originalName });
    if (product) return fromProduct(originalName, product, "go_upc_cache", 0.88, 0.12);
  }

  const stored = (
    await query(
      `SELECT upc FROM upc_name_aliases
       WHERE name_normalized = $1
       ORDER BY hits DESC
       LIMIT 1`,
      [normalizeName(originalName)]
    )
  ).rows[0];
  if (stored?.upc) {
    const product = await lookupCode(stored.upc, { queryName: originalName });
    if (product) return fromProduct(originalName, product, "go_upc_cache", 0.88, 0.12);
  }

  return null;
}

async function findLocalAlias(originalName, printedSize) {
  const stored = (
    await query(
      `SELECT d.upc, d.item_name, d.brand, d.category, d.pack_size, d.size, d.description, d.source, d.weight
       FROM upc_name_aliases a
       JOIN upc_database d ON d.upc = a.upc
       WHERE a.name_normalized = $1
         AND COALESCE(d.validation_status, '') IS DISTINCT FROM 'rejected'
       ORDER BY a.hits DESC, d.weight DESC
       LIMIT 5`,
      [normalizeName(originalName)]
    )
  ).rows;
  for (const row of stored) {
    if (printedSize && sizeAffinity(printedSize, row) < 0) continue;
    if (!brandFits(originalName, row) || !flavorFits(originalName, row) || !packagingFits(originalName, row)) continue;
    if (!vapeSpecFits(originalName, row)) continue;
    return row;
  }
  return null;
}

export async function matchInvoiceItems(
  items,
  { liveRemote = true, category, region, organizationId, distributorIds } = {}
) {
  const context = await loadMatchingContext({ category, region, organizationId }).catch(() => ({
    category: category || "beverages",
    region: region || "Mexico",
    rules: [],
    conversions: [],
    flavorMap: {},
    brandMap: {},
  }));
  return withMatchingContext(context, () =>
    mapPool(items || [], MATCH_CONCURRENCY, async (item) => {
    const originalName = String(item.item_name || "").trim();
    if (!originalName) {
      return { ...item, match: emptyMatch(originalName) };
    }
    if (isSectionHeader(originalName)) {
      return { ...item, match: emptyMatch(originalName) };
    }

    const correction = await findCorrection(originalName);
    if (correction) {
      return { ...item, match: fromProduct(originalName, correction, "user_correction", 0.97, 0.03) };
    }

    const printedSize = extractSize(originalName) || normalizeSizeValue(item.size);
    const barcode = barcodeFromLine(item, originalName);
    if (barcode) {
      const digits = normalizeGtin(barcode);
      await persistPrintedBarcode(originalName, digits, printedSize);
      const sku = String(item.sku || item.item_number || "").trim();
      if (sku && distributorIds?.length) {
        await rememberDistributorItemAlias({
          distributorId: distributorIds[0],
          itemNumber: sku,
          gtin: digits,
          productName: originalName,
          packSize: printedSize,
          source: "invoice_print",
        }).catch(() => null);
      }
      const stored = await findByUpc(digits, { distributorIds });
      return {
        ...item,
        match: fromProduct(
          originalName,
          stored || {
            upc: digits,
            item_name: originalName,
            size: printedSize || null,
            source: "invoice_print",
          },
          stored ? "upc_exact" : "printed_upc",
          stored ? 0.99 : 0.98,
          stored ? 0.01 : 0.02
        ),
      };
    }

    const sku = String(item.sku || item.item_number || "").trim();
    if (sku && distributorIds?.length) {
      const byItem = await lookupDistributorItemAlias(sku, distributorIds);
      if (byItem?.upc) {
        await rememberNameAlias(originalName, byItem.upc);
        return {
          ...item,
          match: fromProduct(originalName, byItem, "item_number", 0.96, 0.04),
        };
      }
    }

    const alias = await findLocalAlias(originalName, printedSize);
    if (alias) {
      return {
        ...item,
        match: withSizeEquivalentTag(
          fromProduct(originalName, alias, "name_alias", 0.9, 0.1),
          printedSize,
          alias
        ),
      };
    }

    let products = await catalogCandidates(originalName);
    if (!products.length) {
      const loaded = await loadProducts();
      products = loaded.products;
    }
    const threshold = products.length <= 1000 ? 0.72 : FUSE_THRESHOLD;
    const fuse = fuseOver(products, threshold);
    const queryName = searchNameFor(originalName);
    const fuseQuery = fuseQueryFor(originalName, printedSize);
    const results = fuse.search(fuseQuery).filter((result) => (result.score ?? 1) <= threshold);
    const top = pickFuse(results, printedSize, originalName);
    if (top) {
      const sized = printedSize && sizeAffinity(printedSize, top.item) > 0;
      const exactName = normalizeName(top.item.item_name || "") === normalizeName(originalName);
      const confidence = Number(
        Math.min(1, toConfidence(top.score) + (sized ? 0.12 : 0) + (exactName ? 0.15 : 0)).toFixed(4)
      );
      await rememberNameAlias(originalName, top.item.upc);
      return {
        ...item,
        match: withSizeEquivalentTag(
          fromProduct(originalName, top.item, "fuzzy", confidence, top.score ?? 1),
          printedSize,
          top.item
        ),
      };
    }

    const fallback = substringMatch(products, queryName, printedSize, originalName);
    if (fallback && (!printedSize || sizeAffinity(printedSize, fallback.product) > 0)) {
      await rememberNameAlias(originalName, fallback.product.upc);
      return {
        ...item,
        match: withSizeEquivalentTag(
          fromProduct(originalName, fallback.product, "substring", fallback.confidence, fallback.match_score),
          printedSize,
          fallback.product
        ),
      };
    }

    const unknown = unknownSizeFallback(products, printedSize, originalName);
    if (unknown) {
      await rememberNameAlias(originalName, unknown.upc);
      return {
        ...item,
        match: withSizeEquivalentTag(
          fromProduct(originalName, unknown, "brand_flavor", 0.62, 0.38),
          printedSize,
          unknown
        ),
      };
    }

    const equivalent = await sizeEquivalentFallback(products, printedSize, originalName);
    if (equivalent) {
      await rememberNameAlias(originalName, equivalent.product.upc);
      return {
        ...item,
        match: fromProduct(originalName, equivalent.product, "size_equivalent", 0.74, 0.26, {
          note: sizeEquivalentNote(equivalent.catalogSize),
        }),
      };
    }

    if (liveRemote) {
      const remote = await remoteFallback(item, originalName);
      if (remote) {
        await rememberNameAlias(originalName, remote.upc);
        return { ...item, match: remote };
      }
    }

    return {
      ...item,
      match: emptyMatch(
        originalName,
        suggestCandidates({ fuseResults: results, products, printedSize, originalName })
      ),
    };
    })
  );
}

export function invalidateProductCache() {
  cachedProducts = null;
  cachedFuse = null;
  cacheLoadedAt = 0;
  cacheDel(UPC_CACHE_KEY).catch(() => {});
}

export { FUSE_THRESHOLD, catalogCandidates, searchNameFor, expandInvoiceName, NEAR_MATCH_MIN_CONFIDENCE };
