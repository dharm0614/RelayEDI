import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const detail = fs.readFileSync(path.join(import.meta.dirname, "../src/pages/InvoiceDetail.jsx"), "utf8");

test("processed invoice detail has no Sync to Modisoft / POS button", () => {
  assert.doesNotMatch(detail, /Sync to/);
  assert.doesNotMatch(detail, /syncToPos/);
  assert.doesNotMatch(detail, /endpoints\.syncPos/);
  assert.match(detail, /Download EDI/);
  assert.match(detail, /Download CSV/);
});
