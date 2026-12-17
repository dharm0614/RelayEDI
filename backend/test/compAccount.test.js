import test from "node:test";
import assert from "node:assert/strict";
import { pool, query } from "../lib/db.js";
import { seedCompAccounts } from "../db/seedCompAccounts.js";

test("example owner can sign in as a complimentary Example Mart owner", async () => {
  const result = await seedCompAccounts();
  assert.ok(result.granted.includes("buyer@example.com"));

  const user = (
    await query(`SELECT * FROM users WHERE lower(email) = lower($1)`, ["buyer@example.com"])
  ).rows[0];
  assert.ok(user, "comp user exists");
  assert.equal(user.email_verified || user.verified, true);
  assert.equal(user.subscription_status, "active");
  assert.equal(user.password_hash, "example-password-hash");

  const membership = (
    await query(
      `SELECT m.role, o.name, o.slug, o.subscription_status
       FROM organization_members m
       JOIN organizations o ON o.id = m.organization_id
       WHERE m.user_id = $1 AND o.slug = 'example-mart'`,
      [user.id]
    )
  ).rows[0];
  assert.equal(membership.role, "owner");
  assert.equal(membership.name, "Example Mart");
  assert.equal(membership.subscription_status, "active");

  const store = (
    await query(
      `SELECT s.name, s.address, s.subscription_status, s.active
       FROM stores s
       JOIN organizations o ON o.id = s.organization_id
       WHERE o.slug = 'example-mart'
       ORDER BY s.id
       LIMIT 1`
    )
  ).rows[0];
  assert.equal(store.name, "Example Mart");
  assert.equal(store.address, "100 Example Street");
  assert.equal(store.subscription_status, "active");
  assert.equal(store.active, true);
});

test.after(async () => {
  await pool.end();
});
