import { query, pool } from "../lib/db.js";
import { extractSize } from "../services/sizeExtractorService.js";

export async function populateProductSizes() {
  const { rows } = await query(
    "SELECT id, item_name, pack_size FROM upc_database WHERE size IS NULL OR size = ''"
  );
  let updated = 0;
  const batch = [];
  for (const product of rows) {
    const size = extractSize(product.item_name) || extractSize(product.pack_size);
    if (!size) continue;
    batch.push({ id: product.id, size });
    if (batch.length >= 200) {
      updated += await flush(batch, "upc_database");
      batch.length = 0;
    }
  }
  if (batch.length) updated += await flush(batch, "upc_database");

  const items = await query("SELECT id, item_name FROM invoice_items WHERE product_size IS NULL OR product_size = ''");
  let itemsUpdated = 0;
  const itemBatch = [];
  for (const item of items.rows) {
    const size = extractSize(item.item_name);
    if (!size) continue;
    itemBatch.push({ id: item.id, size });
    if (itemBatch.length >= 200) {
      itemsUpdated += await flush(itemBatch, "invoice_items");
      itemBatch.length = 0;
    }
  }
  if (itemBatch.length) itemsUpdated += await flush(itemBatch, "invoice_items");
  return { scanned: rows.length, updated, items_scanned: items.rows.length, items_updated: itemsUpdated };
}

async function flush(batch, table) {
  const ids = batch.map((row) => row.id);
  const sizes = batch.map((row) => row.size);
  const column = table === "invoice_items" ? "product_size" : "size";
  const result = await query(
    `UPDATE ${table} AS d
     SET ${column} = v.size
     FROM unnest($1::int[], $2::text[]) AS v(id, size)
     WHERE d.id = v.id`,
    [ids, sizes]
  );
  return result.rowCount;
}

if (process.argv[1] && process.argv[1].endsWith("populate-product-sizes.js")) {
  populateProductSizes()
    .then(async (result) => {
      const filled = (await query("SELECT COUNT(*)::int AS n FROM upc_database WHERE size IS NOT NULL")).rows[0].n;
      console.log(
        `Product sizes filled. scanned=${result.scanned} updated=${result.updated} items_updated=${result.items_updated} with_size=${filled}`
      );
      await pool.end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
