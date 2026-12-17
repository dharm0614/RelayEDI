import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { pool, query } from "../lib/db.js";
import { authRouter } from "../routes/auth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("register page does not render a clickable verification URL", () => {
  const source = fs.readFileSync(path.join(__dirname, "../../frontend/src/pages/Register.jsx"), "utf8");
  assert.equal(source.includes("verify_url"), false);
  assert.equal(source.includes("/verify?token="), false);
});

test("register API never returns the verification token or URL", async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRouter);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const email = `hide-verify-${Date.now()}@example.com`;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email,
        password: "password123",
        organization_name: "Hide Verify Store",
        store_name: "Hide Verify Store",
      }),
    });
    const body = await response.json();
    assert.equal(response.status, 201, JSON.stringify(body));
    assert.equal(Object.hasOwn(body, "verify_url"), false);
    const payload = JSON.stringify(body);
    assert.doesNotMatch(payload, /\/verify\?token=/);
    assert.doesNotMatch(payload, /verification_token/);
    const stored = (await query("SELECT verification_token FROM users WHERE email = $1", [email])).rows[0];
    assert.ok(stored?.verification_token, "token is stored for the email, not the browser");
    assert.equal(payload.includes(stored.verification_token), false);
  } finally {
    const user = (await query("SELECT id FROM users WHERE email = $1", [email])).rows[0];
    if (user) {
      const members = await query("SELECT organization_id FROM organization_members WHERE user_id = $1", [user.id]);
      await query("DELETE FROM audit_logs WHERE user_id = $1", [user.id]);
      await query("DELETE FROM organization_members WHERE user_id = $1", [user.id]);
      for (const member of members.rows) {
        await query("DELETE FROM store_members WHERE store_id IN (SELECT id FROM stores WHERE organization_id = $1)", [
          member.organization_id,
        ]).catch(() => {});
        await query("DELETE FROM stores WHERE organization_id = $1", [member.organization_id]);
        await query("DELETE FROM audit_logs WHERE organization_id = $1", [member.organization_id]);
        await query("DELETE FROM organizations WHERE id = $1", [member.organization_id]);
      }
      await query("DELETE FROM users WHERE id = $1", [user.id]);
    }
    await new Promise((resolve) => server.close(resolve));
  }
});

test.after(async () => {
  await pool.end();
});
