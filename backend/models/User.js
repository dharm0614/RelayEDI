import { query } from "../lib/db.js";

export async function findUserByEmail(email) {
  return (await query("SELECT * FROM users WHERE email = $1", [email])).rows[0] || null;
}

export async function findUserById(id) {
  return (await query("SELECT * FROM users WHERE id = $1", [id])).rows[0] || null;
}
