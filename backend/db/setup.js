import { pool, query } from "../lib/db.js";
import { migrate } from "./migrations/migrate.js";

async function setup() {
  await migrate();
  const finalCount = await query("SELECT COUNT(*)::int AS count FROM upc_database");
  const sources = await query(
    `SELECT source, COUNT(*)::int AS n FROM upc_database GROUP BY source ORDER BY n DESC`
  );
  console.log(`invoice_ocr_db ready. ${finalCount.rows[0].count} UPC records loaded.`);
  for (const row of sources.rows) {
    console.log(`  ${row.source}: ${row.n}`);
  }
  await pool.end();
}

setup().catch((err) => {
  console.error("Database setup failed:", err);
  process.exit(1);
});
