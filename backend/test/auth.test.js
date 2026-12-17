import test from "node:test";
import assert from "node:assert/strict";
import { pool, query } from "../lib/db.js";
import { signToken } from "../middleware/auth.js";
import jwt from "jsonwebtoken";

test("Relay JWT secret and dataset are configured", () => {
  assert.ok(process.env.JWT_SECRET);
  assert.ok(process.env.JWT_SECRET.length >= 16);
  assert.equal(process.env.BIGQUERY_DATASET_ID || "invoice_ocr_analytics", "invoice_ocr_analytics");
});

test("signed tokens use this app's JWT secret", () => {
  const token = signToken({ id: 1, email: "owner@store.test", store_name: "Ridgeway Market" });
  const payload = jwt.verify(token, process.env.JWT_SECRET);
  assert.equal(payload.email, "owner@store.test");
});

test("upc catalog keeps seed GTINs and drops synthetic catalog rows", async () => {
  const { rows } = await query("SELECT source, COUNT(*)::int AS count FROM upc_database GROUP BY source");
  const seed = rows.find((row) => row.source === "seed");
  assert.ok(seed && seed.count >= 80, "seed catalog should remain after dropping synthetic rows");
  const fake = rows.find((row) => row.source === "go_upc_catalog");
  assert.ok(!fake, "synthetic go_upc_catalog rows should stay deleted");
});

test.after(async () => {
  await pool.end();
});
