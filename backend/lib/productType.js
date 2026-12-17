/**
 * Coarse product type for gap-filler verification.
 *
 * A web search for "PILL BLACK PANTHER 2PK UPC barcode" returns the Disney
 * Blu-ray, and "PILL BLACK MAMBA" returns Mamba fruit chews. Brand and flavor
 * checks pass on the shared words, so the type of thing has to be compared too.
 *
 * Types are only ever compared when both sides resolve one. An unknown type
 * never rejects a candidate, so grocery lines that name no product type keep
 * matching exactly as before.
 */

function fold(value) {
  return ` ${String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;
}

/** Ordered: the first hit wins, so specific media/vape terms precede generic ones. */
const NAME_PATTERNS = [
  ["media", /\b(blu ?ray|bluray|dvd|4k ?uhd|uhd|digital code|widescreen|box set|soundtrack|video game|xbox|playstation|nintendo|paperback|hardcover|audiobook|vinyl lp)\b/],
  ["vape", /\b(vape|vapor|e ?cig|e ?cigarette|e ?liquid|eliquid|disposable|puffs?|pod|pods|cartridge|nicotine|elfbar|elf bar|geek ?bar|lost mary|vuse|njoy|juul)\b/],
  ["tobacco", /\b(cigarette|cigarettes|cigar|cigars|cigarillo|rolling papers?|pipe tobacco|snuff|snus|nicotine pouch|chewing tobacco)\b/],
  ["supplement", /\b(pill|pills|capsule|capsules|tablet|tablets|softgel|supplement|supplements|enhancement|vitamin|vitamins|probiotic)\b/],
  ["candy", /\b(candy|gummy|gummies|chews?|lollipop|licorice|marshmallow|chocolate bar|bubble gum)\b/],
  ["beverage", /\b(soda|cola|juice|nectar|drink|energy drink|sports drink|bottled water|sparkling water|beer|wine|seltzer|iced tea|lemonade)\b/],
  ["snack", /\b(chips|crisps|pretzels|popcorn|crackers|tortilla|jerky|peanuts|granola)\b/],
  ["household", /\b(detergent|bleach|paper towels?|toilet paper|trash bags?|dish soap|laundry)\b/],
  ["automotive", /\b(motor oil|antifreeze|wiper blade|spark plug|car wash)\b/],
];

/** Only categories whose meaning is unambiguous. Go-UPC categories are noisy. */
const CATEGORY_PATTERNS = [
  ["media", /\b(film|television|dvd|blu ?ray|movies?|music|books?|video games?)\b/],
  ["supplement", /\b(vitamins?|supplements?)\b/],
  ["vape", /\bvapes?\b/],
  ["tobacco", /\btobacco\b/],
];

function firstMatch(patterns, text) {
  for (const [type, re] of patterns) {
    if (re.test(text)) return type;
  }
  return null;
}

export function productTypeOf(product) {
  if (!product) return null;
  const text = typeof product === "string" ? product : `${product.item_name || ""} ${product.brand || ""} ${product.description || ""}`;
  const byName = firstMatch(NAME_PATTERNS, fold(text));
  if (byName) return byName;
  if (typeof product === "string") return null;
  return firstMatch(CATEGORY_PATTERNS, fold(product.category));
}

/**
 * Explicit pack counts such as "2PK", "(24CT)", or "Single". A 2-pack line must
 * not resolve to the single-unit barcode: they are different GTINs.
 */
export function packCountsIn(text) {
  const hay = fold(text);
  const counts = new Set();
  if (/\bsingle\b/.test(hay)) counts.add(1);
  for (const match of hay.matchAll(/\b(\d{1,3})\s*(?:pk|ct|pack|packs|count)\b/g)) {
    const n = Number(match[1]);
    if (n >= 1 && n <= 500) counts.add(n);
  }
  return counts;
}

export function packCountsConflict(invoiceText, catalogText) {
  const invoice = packCountsIn(invoiceText);
  const catalog = packCountsIn(catalogText);
  if (!invoice.size || !catalog.size) return false;
  return ![...invoice].some((n) => catalog.has(n));
}
