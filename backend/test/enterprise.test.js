import test from "node:test";
import assert from "node:assert/strict";
import { can } from "../middleware/permissions.js";
import { generateApiKey, webhookSignature, hashSecret, verifySecret } from "../utils/crypto.js";
import { signAccessToken, verifyAccessToken } from "../utils/jwt.js";
import { TIERS } from "../utils/validators.js";
import { query, pool } from "../lib/db.js";

test("RBAC matrix: owner is unrestricted, store user cannot manage billing", () => {
  assert.equal(can("owner", "billing.read"), true);
  assert.equal(can("admin", "members.invite"), true);
  assert.equal(can("user", "invoices.write"), true);
  assert.equal(can("user", "keys.write"), false);
  assert.equal(can("user", "audit.read"), false);
});

test("plan tiers cap store counts for starter and growth", () => {
  assert.equal(TIERS.starter.stores, 5);
  assert.equal(TIERS.growth.stores, 25);
  assert.equal(TIERS.enterprise.stores, Infinity);
});

test("API keys hash with bcrypt and verify", async () => {
  const raw = generateApiKey();
  assert.match(raw, /^ioc_live_/);
  const hashed = await hashSecret(raw);
  assert.equal(await verifySecret(raw, hashed), true);
  assert.equal(await verifySecret("wrong", hashed), false);
});

test("webhook signatures are HMAC-SHA256 hex", () => {
  const body = JSON.stringify({ event: "invoice_processed" });
  const sig = webhookSignature("whsec_test", body);
  assert.equal(sig, webhookSignature("whsec_test", body));
  assert.notEqual(sig, webhookSignature("other", body));
  assert.equal(sig.length, 64);
});

test("access tokens include org_id, role, and optional store_id", () => {
  const token = signAccessToken({
    user: { id: 9, email: "owner@org.test" },
    org: { id: 3 },
    role: "owner",
  });
  const payload = verifyAccessToken(token);
  assert.equal(payload.sub, 9);
  assert.equal(payload.org_id, 3);
  assert.equal(payload.role, "owner");
  assert.equal(payload.store_id ?? null, null);
  assert.ok(payload.exp - payload.iat >= 13 * 24 * 60 * 60);
});

test("stores have per-store Stripe subscription columns", async () => {
  const columns = (
    await query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'stores'
         AND column_name = ANY($1)`,
      [["stripe_subscription_id", "subscription_status", "stripe_customer_id", "current_period_end"]]
    )
  ).rows.map((r) => r.column_name);
  for (const name of ["stripe_subscription_id", "subscription_status", "stripe_customer_id", "current_period_end"]) {
    assert.ok(columns.includes(name), `missing stores.${name}`);
  }
});

test("enterprise tables exist after migration", async () => {
  const tables = (
    await query(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
         AND table_name = ANY($1)`,
      [[
        "organizations",
        "organization_members",
        "stores",
        "invoices",
        "invoice_items",
        "api_keys",
        "webhooks",
        "audit_logs",
      ]]
    )
  ).rows.map((r) => r.table_name);
  for (const name of [
    "organizations",
    "organization_members",
    "stores",
    "invoices",
    "invoice_items",
    "api_keys",
    "webhooks",
    "audit_logs",
  ]) {
    assert.ok(tables.includes(name), `missing ${name}`);
  }
});

test.after(async () => {
  await pool.end();
});
