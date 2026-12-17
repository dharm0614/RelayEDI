import { query } from "../lib/db.js";

export async function searchUpc({ q = "", limit = 50 }) {
  const like = `%${q}%`;
  return (
    await query(
      `SELECT id, upc, item_name, brand, category, pack_size, supplier
       FROM upc_database
       WHERE ($1 = '%%' OR item_name ILIKE $1 OR brand ILIKE $1 OR upc ILIKE $1)
       ORDER BY item_name
       LIMIT $2`,
      [like, limit]
    )
  ).rows;
}
