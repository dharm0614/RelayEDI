import { query } from "../lib/db.js";

export async function listStores(orgId) {
  return (await query("SELECT * FROM stores WHERE organization_id = $1 ORDER BY created_at", [orgId])).rows;
}

export async function findStore(id, orgId) {
  return (
    await query("SELECT * FROM stores WHERE id = $1 AND organization_id = $2", [id, orgId])
  ).rows[0] || null;
}
