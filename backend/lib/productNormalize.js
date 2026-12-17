/**
 * Canonical brand, flavor, size, and spelling maps used at catalog ingest
 * and when writing product_aliases. Matching still requires a real UPC.
 */

import { companyPrefix } from "./gtin.js";
import { normalizeSizeValue, sizeToMl } from "../services/sizeExtractorService.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { FLAVOR_CANONICAL } from "./flavorCanonical.js";

export { FLAVOR_CANONICAL, canonicalFlavor, flavorAliasList } from "./flavorCanonical.js";

export const CANONICAL_BRANDS = {
  aloevine: ["aloevine", "aloe vine", "aloe vera", "aloe"],
  jumex: ["jumex"],
  jarritos: ["jarrito", "jarritos"],
  electrolit: ["electrolit", "electrolito"],
  paketaxo: ["paketaxo", "paketazo"],
  "amp 365": ["amp 365", "amp365", "amp"],
  "topo chico": ["topo chico", "topochico", "topo-chico", "topochigo"],
  foco: ["foco"],
  boing: ["boing"],
  raptor: ["raptor"],
  "vive 100": ["vive 100", "vive100", "vive"],
  volt: ["volt"],
  "coca-cola": ["coca-cola", "coca cola", "cocacola", "coke"],
  pepsi: ["pepsi", "pepsi cola", "pepsicola"],
  "elf bar": ["elf bar", "elfbar", "elf-bar", "elfliq"],
  juul: ["juul", "juul pods"],
  "lost mary": ["lost mary", "lostmary", "lost-mary"],
  "geek bar": ["geek bar", "geekbar", "geek-bar"],
  hyde: ["hyde", "hyde edge", "hyde plus"],
  breeze: ["breeze", "breeze pro", "breeze plus"],
};

/** Tokens that identify a brand in a catalog title. Short stems like "aloe" are aliases, not detectors. */
export const BRAND_DETECT = {
  aloevine: ["aloevine", "aloe vine"],
  jumex: ["jumex"],
  jarritos: ["jarrito", "jarritos"],
  electrolit: ["electrolit", "electrolito"],
  paketaxo: ["paketaxo", "paketazo"],
  "amp 365": ["amp 365", "amp365"],
  "topo chico": ["topo chico", "topochico", "topo-chico", "topochigo"],
  foco: ["foco"],
  boing: ["boing"],
  raptor: ["raptor"],
  "vive 100": ["vive 100", "vive100"],
  volt: ["volt"],
  "coca-cola": ["coca-cola", "coca cola", "cocacola"],
  pepsi: ["pepsi", "pepsi cola", "pepsicola"],
  "elf bar": ["elf bar", "elfbar", "elf-bar"],
  juul: ["juul"],
  "lost mary": ["lost mary", "lostmary", "lost-mary"],
  "geek bar": ["geek bar", "geekbar"],
};

/** GS1 prefixes that identify a brand even when the brand field is a flavor. */
export const PREFIX_BRANDS = {
  8966500: "aloevine",
  7501013: "jumex",
};

export const LINE_NICKNAMES = {
  paketaxo: { verde: ["botanero"], green: ["botanero"] },
  paketazo: { verde: ["botanero"], green: ["botanero"] },
};

const SIZE_PAIRS = [
  ["500ml", "16.9oz"],
  ["500ml", "16.09oz"],
  ["1.5L", "50.7oz"],
  ["1.5L", "1500ml"],
  ["12oz", "355ml"],
  ["12.5oz", "370ml"],
  ["625ml", "21.1oz"],
];

const HISPANIC_BRANDS = new Set([
  "jumex",
  "jarritos",
  "electrolit",
  "aloevine",
  "paketaxo",
  "foco",
  "boing",
  "vive 100",
  "topo chico",
  "volt",
  "raptor",
]);

function fold(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function normalizeAliasValue(value) {
  return fold(value);
}

export function splitGluedFlavors(text) {
  return fold(text)
    .replace(/fresabanan[aoe]?/g, " strawberry banana ")
    .replace(/strawberrybanana/g, " strawberry banana ")
    .replace(/fraisebanane/g, " strawberry banana ")
    .replace(/cocopin[ae]?/g, " coconut pineapple ")
    .replace(/coconutpineapple/g, " coconut pineapple ")
    .replace(/peachmango|mangopeach/g, " peach mango ");
}

function hay(product) {
  return splitGluedFlavors(
    `${product?.item_name || ""} ${product?.brand || ""} ${product?.description || ""} ${product?.name_normalized || ""}`
  );
}

export function canonicalBrandFor(product) {
  const prefix = companyPrefix(product?.upc);
  if (prefix && PREFIX_BRANDS[prefix]) return PREFIX_BRANDS[prefix];
  const blob = hay(product);
  for (const [canonical, aliases] of Object.entries(BRAND_DETECT)) {
    if (aliases.some((alias) => new RegExp(`(?:^| )${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?: |$)`).test(` ${blob} `))) {
      return canonical;
    }
  }
  const brand = fold(product?.brand);
  if (brand && CANONICAL_BRANDS[brand]) return brand;
  return brand || "";
}

export function flavorTokensFrom(product) {
  const blob = ` ${hay(product)} `;
  const out = new Set();
  for (const [token, canonical] of Object.entries(FLAVOR_CANONICAL)) {
    if (new RegExp(`(?:^| )${token}(?: |$)`).test(blob)) out.add(canonical);
  }
  const brand = canonicalBrandFor(product);
  const nicks = LINE_NICKNAMES[brand] || {};
  for (const [from, to] of Object.entries(nicks)) {
    if (new RegExp(`(?:^| )${from}(?: |$)`).test(blob)) {
      for (const item of to) out.add(item);
    }
  }
  return [...out];
}

export function sizeAliasesFor(product) {
  const printed =
    normalizeSizeValue(product?.size) ||
    normalizeSizeValue(product?.pack_size) ||
    null;
  if (!printed) return [];
  const key = printed.toLowerCase().replace(/\s+/g, "");
  const out = new Set([key]);
  const ml = sizeToMl(printed);
  if (ml != null) {
    if (Math.abs(ml - 1500) / 1500 <= 0.04) {
      out.add("1.5l");
      out.add("50.7oz");
    }
    if (Math.abs(ml - 500) / 500 <= 0.04) {
      out.add("500ml");
      out.add("16.9oz");
    }
  }
  for (const [a, b] of SIZE_PAIRS) {
    if (key === a.toLowerCase() || key === b.toLowerCase()) {
      out.add(a.toLowerCase());
      out.add(b.toLowerCase());
    }
  }
  return [...out];
}

export function lineCodesFrom(product) {
  const blob = hay(product);
  const skip = new Set(["200", "237", "250", "330", "335", "355", "370", "413", "450", "473", "475", "500", "520", "600", "625", "750", "946", "960"]);
  const out = [];
  for (const match of blob.matchAll(/\b(\d{3})\b/g)) {
    if (!skip.has(match[1])) out.push(match[1]);
  }
  if (/\bamp\b/.test(blob) && /\b365\b/.test(blob)) out.push("365");
  return [...new Set(out)];
}

export function regionFor(product) {
  const brand = canonicalBrandFor(product);
  const blob = hay(product);
  if (HISPANIC_BRANDS.has(brand) || /\bmexic|\bhispani|\blatino/.test(blob)) return "hispanic";
  const prefix = companyPrefix(product?.upc);
  if (prefix?.startsWith("750")) return "mexican";
  return "";
}

/**
 * Alias rows to persist for one upc_database product.
 */
export function aliasesForProduct(product) {
  const upc = String(product?.upc || "").trim();
  if (!upc) return [];
  const rows = [];
  function add(type, value) {
    const raw = String(value || "").trim();
    const normalized = normalizeAliasValue(raw);
    if (!normalized || normalized.length < 2) return;
    rows.push({ upc, alias_type: type, alias_value: raw, alias_value_normalized: normalized });
  }

  const brand = canonicalBrandFor(product);
  if (brand && CANONICAL_BRANDS[brand]) {
    for (const alias of CANONICAL_BRANDS[brand]) add("brand", alias);
    add("spelling", brand);
  } else if (brand && !["aloe", "amp", "pineapple", "green"].includes(brand)) {
    add("brand", brand);
  }
  if (brand === "paketaxo") {
    add("spelling", "paketazo");
    add("name", "botanero");
  }
  if (brand === "aloevine") {
    add("brand", "Aloe");
    add("brand", "Aloevine");
  }

  for (const flavor of flavorTokensFrom(product)) add("flavor", flavor);
  for (const size of sizeAliasesFor(product)) add("size", size);
  for (const code of lineCodesFrom(product)) add("code", code);
  const region = regionFor(product);
  if (region) add("region", region);

  const name = product?.item_name || "";
  if (name) add("name", normalizeName(name) || name);

  const seen = new Set();
  return rows.filter((row) => {
    const key = `${row.alias_type}:${row.alias_value_normalized}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function hasWord(haystack, token) {
  const needle = fold(token);
  if (!needle) return false;
  return new RegExp(`(?:^| )${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?: |$)`).test(` ${fold(haystack)} `);
}

export function searchNeedlesForInvoice(name) {
  const folded = splitGluedFlavors(name);
  const tokens = folded.split(/\s+/).filter((token) => token.length >= 2);
  const needles = new Set(tokens);
  for (const [canonical, aliases] of Object.entries(CANONICAL_BRANDS)) {
    if (aliases.some((alias) => needles.has(alias) || hasWord(folded, alias))) {
      aliases.forEach((alias) => needles.add(alias));
      needles.add(canonical);
    }
  }
  for (const [from, to] of Object.entries(FLAVOR_CANONICAL)) {
    if (needles.has(from)) needles.add(to);
  }
  if (needles.has("paketazo") || needles.has("paketaxo")) {
    needles.add("paketaxo");
    needles.add("paketazo");
    if (needles.has("verde") || needles.has("green")) needles.add("botanero");
  }
  return [...needles];
}
