import dotenv from "dotenv";
dotenv.config();
import fs from "fs/promises";
import { pool, query } from "../lib/db.js";
await fs.mkdir("/tmp/invoice23", { recursive: true });
const { rows } = await query(
  `SELECT id, filename, mime_type, page_number, bytes FROM invoice_files WHERE invoice_id = 23 ORDER BY page_number NULLS LAST, id`
);
for (const row of rows) {
  const ext = String(row.mime_type || "").includes("png") ? "png" : "jpg";
  const dest = `/tmp/invoice23/page-${row.page_number || row.id}.${ext}`;
  const buf = Buffer.isBuffer(row.bytes) ? row.bytes : Buffer.from(row.bytes);
  await fs.writeFile(dest, buf);
  console.log(JSON.stringify({ id: row.id, page: row.page_number, dest, bytes: buf.length }));
}
await pool.end();
