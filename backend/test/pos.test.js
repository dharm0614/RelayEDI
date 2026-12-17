import test from "node:test";
import assert from "node:assert/strict";
import { organizeInvoiceItems, posRows } from "../services/invoiceOrganize.js";
import { csvGenerateAndDownload, syncInvoiceToPos } from "../services/posIntegrationService.js";
import { encryptSecret, decryptSecret } from "../utils/crypto.js";
import { query, pool } from "../lib/db.js";

test("organizes invoice lines and merges duplicate UPCs", () => {
  const organized = organizeInvoiceItems([
    { id: 1, item_name: "Coke 20oz", matched_upc: "049000006346", quantity: 12, unit_price: 1.5, total_price: 18, category: "beverages", supplier: "McLane" },
    { id: 2, item_name: "Coca-Cola 20oz", matched_upc: "049000006346", quantity: 12, unit_price: 1.5, total_price: 18, category: "beverages", supplier: "McLane" },
    { id: 3, item_name: "Unknown candy", quantity: 6, unit_price: 1, total_price: 6, category: "candy", supplier: "Core-Mark" },
  ]);
  assert.equal(organized.summary.item_count, 3);
  assert.equal(organized.summary.matched, 2);
  assert.equal(organized.summary.match_rate, 67);
  assert.equal(organized.summary.ready, false);
  assert.match(organized.summary.label, /3 items, 67% matched/);
  const coke = organized.by_upc.find((row) => row.upc === "049000006346");
  assert.equal(coke.quantity, 24);
  assert.equal(coke.lines, 2);
  assert.equal(organized.by_category.length, 2);
  assert.equal(organized.by_supplier.length, 2);
});

test("POS row format matches Modisoft CSV columns", () => {
  const rows = posRows(
    [{ item_name: "Doritos", matched_upc: "028400064316", brand: "Frito-Lay", quantity: 12, unit_price: 3.29, total_price: 39.48, category: "snacks", supplier: "McLane" }],
    "McLane"
  );
  assert.deepEqual(Object.keys(rows[0]), [
    "upc",
    "item_description",
    "brand",
    "quantity",
    "unit_cost",
    "total_cost",
    "category",
    "supplier",
    "pack_size",
  ]);
  assert.equal(rows[0].upc, "028400064316");
});

test("CSV fallback always generates a downloadable payload", async () => {
  const result = await csvGenerateAndDownload({
    invoice: { supplier: "McLane" },
    items: [{ item_name: "Coke", upc: "049000006346", quantity: 1, unit_price: 1.49, total_price: 1.49, match: { upc: "049000006346", brand: "Coca-Cola", category: "beverages" } }],
  });
  assert.equal(result.status, "success");
  assert.match(result.csv, /049000006346/);
});

test("encrypts POS credentials at rest", () => {
  const token = "sq0atp-test-token-123456";
  const enc = encryptSecret(token);
  assert.notEqual(enc, token);
  assert.equal(decryptSecret(enc), token);
});

test("failed POS upload returns CSV fallback and writes a log row", async () => {
  const store = (await query("SELECT * FROM stores ORDER BY id LIMIT 1")).rows[0];
  assert.ok(store);
  await query(
    `UPDATE stores SET connected_pos_system = 'modisoft', pos_api_key_encrypted = $1, pos_sync_enabled = TRUE WHERE id = $2`,
    [encryptSecret("demo-key"), store.id]
  );
  const invoice = (await query("SELECT * FROM invoices WHERE store_id = $1 ORDER BY id DESC LIMIT 1", [store.id])).rows[0];
  const items = invoice
    ? (await query("SELECT * FROM invoice_items WHERE invoice_id = $1", [invoice.id])).rows
    : [{ item_name: "Coke", matched_upc: "049000006346", quantity: 1, unit_price: 1, total_price: 1 }];
  const result = await syncInvoiceToPos({
    store: { ...store, connected_pos_system: "modisoft", pos_api_key_encrypted: encryptSecret("demo-key"), pos_config_encrypted: null },
    invoice: invoice || { id: null, supplier: "McLane" },
    items,
  });
  assert.equal(result.status, "failed");
  assert.equal(result.fallback_csv, true);
  assert.ok(result.csv != null);
  const logs = await query("SELECT * FROM pos_sync_logs WHERE store_id = $1 ORDER BY id DESC LIMIT 1", [store.id]);
  assert.equal(logs.rows[0].status, "failed");
});

test("pos connection columns and logs table exist", async () => {
  const columns = (
    await query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name = 'stores' AND column_name = ANY($1)`,
      [["connected_pos_system", "pos_api_key_encrypted", "pos_sync_enabled"]]
    )
  ).rows.map((r) => r.column_name);
  for (const name of ["connected_pos_system", "pos_api_key_encrypted", "pos_sync_enabled"]) {
    assert.ok(columns.includes(name), name);
  }
  const tables = await query(`SELECT to_regclass('public.pos_sync_logs') AS name`);
  assert.equal(tables.rows[0].name, "pos_sync_logs");
});

test.after(async () => {
  await pool.end();
});
