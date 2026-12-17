import jwt from "jsonwebtoken";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import { query } from "../lib/db.js";

const ACCESS_TTL = "14d";
const REFRESH_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export function signAccessToken({ user, org, role, store, storeId }) {
  const store_id = store?.id ?? storeId ?? null;
  return jwt.sign(
    {
      sub: user.id,
      email: user.email,
      org_id: org?.id || null,
      role: role || null,
      store_id,
    },
    process.env.JWT_SECRET,
    { expiresIn: ACCESS_TTL }
  );
}

export function verifyAccessToken(token) {
  return jwt.verify(token, process.env.JWT_SECRET);
}

export async function issueRefreshToken(userId) {
  const raw = crypto.randomBytes(32).toString("hex");
  const token_hash = await bcrypt.hash(raw, 10);
  await query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at)
     VALUES ($1, $2, NOW() + INTERVAL '14 days')`,
    [userId, token_hash]
  );
  return raw;
}

export async function rotateRefreshToken(raw) {
  const { rows } = await query(
    `SELECT * FROM refresh_tokens WHERE revoked = FALSE AND expires_at > NOW() ORDER BY id DESC LIMIT 50`
  );
  for (const row of rows) {
    if (await bcrypt.compare(raw, row.token_hash)) {
      await query("UPDATE refresh_tokens SET revoked = TRUE WHERE id = $1", [row.id]);
      return issueRefreshToken(row.user_id).then((token) => ({ userId: row.user_id, token }));
    }
  }
  return null;
}

export async function revokeRefreshToken(raw) {
  const { rows } = await query(`SELECT * FROM refresh_tokens WHERE revoked = FALSE`);
  for (const row of rows) {
    if (await bcrypt.compare(raw, row.token_hash)) {
      await query("UPDATE refresh_tokens SET revoked = TRUE WHERE id = $1", [row.id]);
    }
  }
}
