import { query } from "../lib/db.js";

export async function findOrganization(id) {
  return (await query("SELECT * FROM organizations WHERE id = $1", [id])).rows[0] || null;
}

export async function listOrganizationsForUser(userId) {
  return (
    await query(
      `SELECT o.*, m.role
       FROM organization_members m
       JOIN organizations o ON o.id = m.organization_id
       WHERE m.user_id = $1
       ORDER BY o.created_at`,
      [userId]
    )
  ).rows;
}
