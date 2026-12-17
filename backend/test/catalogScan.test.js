import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { canWriteInvoices } from "../../frontend/src/lib/roles.js";
import { can } from "../middleware/permissions.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("catalog scan is allowed for owners, managers, and reps — not accountants", () => {
  for (const role of ["owner", "admin", "org_admin", "store_manager", "user", "rep"]) {
    assert.equal(can(role, "catalog.scan"), true, role);
  }
  assert.equal(can("accountant", "catalog.scan"), false);
  assert.equal(can("rep", "invoices.write"), false);
  assert.equal(can("rep", "invoices.read"), false);
  assert.equal(canWriteInvoices("rep"), false);
  assert.equal(canWriteInvoices("accountant"), false);
});

test("harvest open-gap fixture is 35 named packs with no invented GTINs", () => {
  const rows = JSON.parse(fs.readFileSync(path.join(__dirname, "../fixtures/harvest-open-gaps.json"), "utf8"));
  assert.equal(rows.length, 35);
  const names = new Set(rows.map((row) => row.item_name));
  assert.equal(names.size, 35);
  for (const row of rows) {
    assert.ok(row.item_name);
    assert.equal(row.upc, undefined);
    assert.equal(row.gtin, undefined);
  }
  assert.ok(rows.some((row) => /FRESA\/BANANA/i.test(row.item_name)));
  assert.ok(rows.some((row) => /AMP 365/i.test(row.item_name)));
  assert.ok(rows.some((row) => /PAKETAZO/i.test(row.item_name)));
});
