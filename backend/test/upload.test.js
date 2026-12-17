import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import { fileFromBase64 } from "../services/invoiceService.js";
import { pool } from "../lib/db.js";

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("fileFromBase64 writes an image buffer for mobile uploads", async () => {
  const file = await fileFromBase64(`data:image/png;base64,${PNG_1X1}`, "image/png");
  assert.ok(file.path);
  assert.equal(file.mimetype, "image/png");
  assert.match(file.filename, /\.png$/);
  const buf = await fs.readFile(file.path);
  assert.ok(buf.length > 0);
  await fs.unlink(file.path);
});

test("fileFromBase64 rejects empty payloads", async () => {
  await assert.rejects(() => fileFromBase64(""), /base64 is required/);
});

test.after(async () => {
  await pool.end();
});
