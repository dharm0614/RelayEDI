import { query } from "../lib/db.js";
import { aliasesForProduct, searchNeedlesForInvoice } from "../lib/productNormalize.js";

const SELECT_PRODUCT = `upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized`;

export async function replaceProductAliases(product) {
  const rows = aliasesForProduct(product);
  if (!product?.upc) return [];
  if (!rows.length) return [];
  const values = [];
  const params = [];
  for (const row of rows) {
    const i = params.length;
    params.push(row.upc, row.alias_type, row.alias_value, row.alias_value_normalized);
    values.push(`($${i + 1},$${i + 2},$${i + 3},$${i + 4})`);
  }
  await query(
    `INSERT INTO product_aliases (upc, alias_type, alias_value, alias_value_normalized)
     VALUES ${values.join(",")}
     ON CONFLICT (upc, alias_type, alias_value_normalized) DO UPDATE SET
       alias_value = EXCLUDED.alias_value`,
    params
  );
  return rows;
}

export async function findProductsByAliases(originalName, { limit = 400 } = {}) {
  const needles = searchNeedlesForInvoice(originalName).slice(0, 24);
  if (!needles.length) return [];
  const { rows } = await query(
    `SELECT d.upc, d.item_name, d.brand, d.description, d.pack_size, d.size, d.category, d.source, d.weight, d.name_normalized
     FROM product_aliases a
     JOIN upc_database d ON d.upc = a.upc
     WHERE a.alias_type IN ('brand', 'spelling', 'code')
       AND a.alias_value_normalized = ANY($1::text[])
       AND d.source NOT IN ('generated')
       AND COALESCE(d.validation_status, '') IS DISTINCT FROM 'rejected'
     ORDER BY d.weight DESC NULLS LAST
     LIMIT $2`,
    [needles, limit]
  );
  return mergeAliasRows(rows);
}

function mergeAliasRows(rows) {
  const map = new Map();
  for (const row of rows || []) {
    const upc = String(row?.upc || "").trim();
    if (!upc || map.has(upc)) continue;
    map.set(upc, { ...row, same_company: true, alias_hit: true });
  }
  return [...map.values()];
}

export async function backfillProductAliases({ limit = 4000 } = {}) {
  const { rows } = await query(
    `SELECT ${SELECT_PRODUCT}
     FROM upc_database
     WHERE source NOT IN ('generated')
       AND (
         lower(COALESCE(brand,'')) IN ('aloevine','paketaxo','paketazo','jumex','sabritas')
         OR lower(item_name) LIKE ANY($1::text[])
         OR upc LIKE ANY($2::text[])
       )
     ORDER BY weight DESC NULLS LAST
     LIMIT $3`,
    [
      [
        "%aloevine%",
        "%paketaxo%",
        "%paketazo%",
        "%jumex%",
        "%amp 365%",
      ],
      ["8966500%", "08966500%", "7501013%", "7501011%", "74010059%"],
      limit,
    ]
  );
  let indexed = 0;
  for (const row of rows) {
    await replaceProductAliases(row);
    indexed += 1;
  }
  return { indexed, scanned: rows.length };
}
