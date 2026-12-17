import test from "node:test";
import assert from "node:assert/strict";
import { recoverStuckInvoiceProcessing } from "../services/invoiceService.js";
import { pool } from "../lib/db.js";

test("recoverStuckInvoiceProcessing returns the ids it tries to resume", async () => {
  const resumed = await recoverStuckInvoiceProcessing();
  assert.equal(Array.isArray(resumed), true);
});

test.after(async () => {
  await pool.end();
});
