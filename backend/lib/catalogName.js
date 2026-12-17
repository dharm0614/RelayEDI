/**
 * Catalog display names from Open Food Facts dumps are often the local
 * language string. Longer Russian/Czech titles used to beat a shorter
 * English name on upsert, which hid real GTINs from Fuse.
 */

export function latinLetterCount(value) {
  return (String(value || "").match(/[A-Za-z]/g) || []).length;
}

export function letterCount(value) {
  return (String(value || "").match(/\p{L}/gu) || []).length;
}

export function latinLetterRatio(value) {
  const letters = letterCount(value);
  if (!letters) return 0;
  return latinLetterCount(value) / letters;
}

export function preferCatalogName(current, incoming) {
  const a = String(current || "").replace(/\s+/g, " ").trim();
  const b = String(incoming || "").replace(/\s+/g, " ").trim();
  if (!a) return b;
  if (!b) return a;
  const ra = latinLetterRatio(a);
  const rb = latinLetterRatio(b);
  if (rb >= 0.6 && ra < 0.6) return b;
  if (ra >= 0.6 && rb < 0.6) return a;
  const latinA = latinLetterCount(a);
  const latinB = latinLetterCount(b);
  if (latinB > latinA + 3) return b;
  if (latinA > latinB + 3) return a;
  return b.length > a.length ? b : a;
}

function usableOffName(value) {
  const name = String(value || "").replace(/\s+/g, " ").trim();
  if (name.length < 3) return "";
  if (/^\d+$/.test(name)) return "";
  return name;
}

/**
 * Prefer English/Spanish (or any mostly-Latin) OFF title so matching can
 * see flavor words. Keep the original as a fallback.
 */
export function pickOffProductName(product) {
  const ranked = [
    product?.product_name_en,
    product?.product_name_es,
    product?.product_name_fr,
    product?.generic_name,
    product?.generic_name_en,
    product?.product_name,
    product?.product_name_ru,
  ]
    .map(usableOffName)
    .filter(Boolean);
  if (!ranked.length) return "";
  return ranked.reduce((best, name) => preferCatalogName(best, name));
}

/** PostgreSQL ON CONFLICT fragment: keep a Latin-script name over a longer non-Latin dump title. */
export const ITEM_NAME_UPSERT_SQL = `CASE
  WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.item_name
  WHEN length(regexp_replace(EXCLUDED.item_name, '[^A-Za-z]', '', 'g'))
     > length(regexp_replace(upc_database.item_name, '[^A-Za-z]', '', 'g')) + 3
    THEN EXCLUDED.item_name
  WHEN length(regexp_replace(upc_database.item_name, '[^A-Za-z]', '', 'g'))
     > length(regexp_replace(EXCLUDED.item_name, '[^A-Za-z]', '', 'g')) + 3
    THEN upc_database.item_name
  WHEN length(EXCLUDED.item_name) > length(upc_database.item_name) THEN EXCLUDED.item_name
  ELSE upc_database.item_name
END`;

export const NAME_NORMALIZED_UPSERT_SQL = `CASE
  WHEN upc_database.source IN ('user_correction','seed') THEN upc_database.name_normalized
  WHEN length(regexp_replace(EXCLUDED.item_name, '[^A-Za-z]', '', 'g'))
     > length(regexp_replace(upc_database.item_name, '[^A-Za-z]', '', 'g')) + 3
    THEN EXCLUDED.name_normalized
  WHEN length(regexp_replace(upc_database.item_name, '[^A-Za-z]', '', 'g'))
     > length(regexp_replace(EXCLUDED.item_name, '[^A-Za-z]', '', 'g')) + 3
    THEN upc_database.name_normalized
  WHEN length(EXCLUDED.item_name) > length(upc_database.item_name) THEN EXCLUDED.name_normalized
  ELSE upc_database.name_normalized
END`;
