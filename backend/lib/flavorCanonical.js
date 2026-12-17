/**
 * Canonical flavor list and Spanish / regional / marketing aliases.
 * Matching still requires a real catalog UPC; this only normalizes tokens.
 */

export const CANONICAL_FLAVORS = [
  "original",
  "strawberry",
  "banana",
  "strawberry_banana",
  "pineapple",
  "coconut",
  "coconut_pineapple",
  "peach",
  "mango",
  "peach_mango",
  "lemon",
  "lime",
  "grapefruit",
  "orange",
  "mandarin",
  "tamarind",
  "pomegranate",
  "apple",
  "grape",
  "cherry",
  "blueberry",
  "watermelon",
  "guava",
  "cola",
  "fruit_punch",
  "tutti_frutti",
  "mineral",
  "manzanita",
  "sangria",
  "roasted",
  "botanero",
  "rancheritos",
  "churrumais",
  "jalapeno",
  "nacho",
  "chili",
  "mint",
  "menthol",
  "tobacco",
  "berry",
  "blue_raspberry",
];

/** variant (folded, no accents) → canonical */
export const FLAVOR_CANONICAL = {
  original: "original",
  clasico: "original",
  classico: "original",
  classic: "original",
  natural: "original",
  verde: "original",
  green: "original",

  fresa: "strawberry",
  fraise: "strawberry",
  strawberry: "strawberry",
  strawberries: "strawberry",
  fresa_banana: "strawberry_banana",
  fresabanana: "strawberry_banana",
  fresabanano: "strawberry_banana",
  strawberrybanana: "strawberry_banana",
  strawberry_banana: "strawberry_banana",
  fraisebanane: "strawberry_banana",

  durazno: "peach",
  peche: "peach",
  broskev: "peach",
  peach: "peach",
  peaches: "peach",
  peachmango: "peach_mango",
  mangopeach: "peach_mango",
  peach_mango: "peach_mango",

  pina: "pineapple",
  pinada: "pineapple",
  ananas: "pineapple",
  pineapple: "pineapple",
  pina_coco: "coconut_pineapple",
  coco_pina: "coconut_pineapple",
  coconutpineapple: "coconut_pineapple",
  coconut_pineapple: "coconut_pineapple",

  coco: "coconut",
  kokos: "coconut",
  coconut: "coconut",
  quemado: "roasted",
  roasted: "roasted",
  toasted: "roasted",

  platano: "banana",
  banane: "banana",
  banana: "banana",

  mandarina: "mandarin",
  mandarin: "mandarin",

  tamarindo: "tamarind",
  tamarind: "tamarind",

  toronja: "grapefruit",
  grapefruit: "grapefruit",

  limon: "lemon",
  lemon: "lemon",
  lima: "lime",
  lime: "lime",
  limoncito: "lime",

  botanero: "botanero",
  mango: "mango",
  mangada: "mango",

  naranja: "orange",
  naranjada: "orange",
  orange: "orange",

  granada: "pomegranate",
  pomegranate: "pomegranate",

  manzana: "apple",
  manzanita: "manzanita",
  apple: "apple",

  uva: "grape",
  grape: "grape",

  cereza: "cherry",
  cherry: "cherry",

  mora: "blueberry",
  blueberry: "blueberry",
  mora_azul: "blueberry",
  blue: "blueberry",

  sandia: "watermelon",
  watermelon: "watermelon",

  guayaba: "guava",
  guava: "guava",

  cola: "cola",
  coke: "cola",

  punch: "fruit_punch",
  fruitpunch: "fruit_punch",
  fruit_punch: "fruit_punch",

  tuttifrutti: "tutti_frutti",
  tutti_frutti: "tutti_frutti",
  tutti: "tutti_frutti",

  mineral: "mineral",
  mineragua: "mineral",
  sparkling: "mineral",

  sangria: "sangria",

  churrumaiz: "churrumais",
  churrumais: "churrumais",
  rancherito: "rancheritos",
  rancheritos: "rancheritos",

  jalapeno: "jalapeno",
  jalapeño: "jalapeno",
  nacho: "nacho",
  picositos: "chili",
  chile: "chili",
  chili: "chili",
  picante: "chili",
  fuego: "chili",

  mint: "mint",
  menta: "mint",
  cool_mint: "mint",
  menthol: "menthol",
  mentol: "menthol",
  tobacco: "tobacco",
  tabaco: "tobacco",
  virginia_tobacco: "tobacco",
  berry: "berry",
  berries: "berry",
  mix_berries: "berry",
  mixed_berries: "berry",
  blue_razz: "blue_raspberry",
  bluerazz: "blue_raspberry",
  blue_raspberry: "blue_raspberry",
  strawbery: "strawberry",
};

const COMBO_FLAVORS = [
  ["strawberry_banana", ["strawberry", "banana"]],
  ["coconut_pineapple", ["coconut", "pineapple"]],
  ["peach_mango", ["peach", "mango"]],
];

function fold(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function normalizeFlavorKey(value) {
  return fold(value).replace(/\s+/g, "_");
}

export function canonicalFlavor(value) {
  const key = normalizeFlavorKey(value);
  if (!key) return "";
  if (FLAVOR_CANONICAL[key]) return FLAVOR_CANONICAL[key];
  const spaced = fold(value);
  if (FLAVOR_CANONICAL[spaced.replace(/\s+/g, "_")]) return FLAVOR_CANONICAL[spaced.replace(/\s+/g, "_")];
  if (FLAVOR_CANONICAL[spaced.split(/\s+/)[0]]) return FLAVOR_CANONICAL[spaced.split(/\s+/)[0]];
  return "";
}

export function flavorAliasList(canonical) {
  const target = canonicalFlavor(canonical) || fold(canonical).replace(/\s+/g, "_");
  const out = new Set([target]);
  for (const [from, to] of Object.entries(FLAVOR_CANONICAL)) {
    if (to === target) out.add(from.replace(/_/g, " "));
  }
  for (const [combo, parts] of COMBO_FLAVORS) {
    if (combo === target) parts.forEach((part) => out.add(part));
  }
  return [...out];
}

export function isCanonicalFlavor(value) {
  const canonical = canonicalFlavor(value);
  return Boolean(canonical) && CANONICAL_FLAVORS.includes(canonical);
}

export function flavorsFromText(text) {
  const blob = ` ${fold(text).replace(/fresabanan[aoe]?/g, " strawberry banana ").replace(/cocopin[ae]?/g, " coconut pineapple ")} `;
  const found = new Set();
  const keys = Object.keys(FLAVOR_CANONICAL).sort((a, b) => b.length - a.length);
  for (const token of keys) {
    const needle = token.replace(/_/g, " ");
    if (new RegExp(`(?:^| )${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?: |$)`).test(blob)) {
      found.add(FLAVOR_CANONICAL[token]);
    }
  }
  if (found.has("strawberry") && found.has("banana")) found.add("strawberry_banana");
  if (found.has("coconut") && found.has("pineapple")) found.add("coconut_pineapple");
  if (found.has("peach") && found.has("mango")) found.add("peach_mango");
  return [...found];
}

/**
 * Pick a single stored flavor. Combos win over singles. "original" if nothing matches.
 */
export function primaryFlavorFrom(product) {
  const explicit = canonicalFlavor(product?.flavor);
  if (explicit) return explicit;
  const blob = `${product?.item_name || ""} ${product?.brand || ""} ${product?.description || ""} ${product?.original_flavor || ""}`;
  const found = flavorsFromText(blob);
  const combo = found.find((name) =>
    ["strawberry_banana", "coconut_pineapple", "peach_mango"].includes(name)
  );
  if (combo) return combo;
  const distinctive = found.filter((name) => name !== "original");
  if (distinctive.length === 1) return distinctive[0];
  if (distinctive.length > 1) return distinctive.sort().join("_");
  return "original";
}

export function unrecognizedFlavorToken(text) {
  const folded = fold(text);
  const match = folded.match(/\b(?:sabor|flavor|flavour|taste)\s+([a-z]+)/);
  if (!match) return "";
  const token = match[1];
  if (canonicalFlavor(token) || token.length < 3) return "";
  return token;
}
