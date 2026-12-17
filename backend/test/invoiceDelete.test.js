import test from "node:test";
import assert from "node:assert/strict";
import { pool, query } from "../lib/db.js";
import { deleteInvoicesForOrg, parseInvoiceIds } from "../services/invoiceService.js";

async function seedOrg(label) {
  const slug = `del-${label}-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
  const org = (
    await query("INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id", [`Delete ${label}`, slug])
  ).rows[0];
  const store = (
    await query("INSERT INTO stores (organization_id, name) VALUES ($1, $2) RETURNING id", [org.id, `${label} store`])
  ).rows[0];
  return { org, store };
}

async function seedInvoice(storeId, number) {
  const invoice = (
    await query(
      `INSERT INTO invoices (store_id, supplier, supplier_name, invoice_number, items, total_amount)
       VALUES ($1::int, $2::text, $3::text, $4::text, '[]'::jsonb, 12.50) RETURNING id`,
      [storeId, "Test Supplier", "Test Supplier", number]
    )
  ).rows[0];
  await query(
    `INSERT INTO invoice_items (invoice_id, item_name, quantity, unit_price, total_price)
     VALUES ($1, 'Test item', 1, 12.50, 12.50)`,
    [invoice.id]
  );
  return invoice;
}

test("parseInvoiceIds keeps unique positive integers", () => {
  assert.deepEqual(parseInvoiceIds(["1", 1, 2, "nope", 0, -3, 2.5]), [1, 2]);
  assert.deepEqual(parseInvoiceIds(null), []);
});

test("bulk delete removes selected invoices for one org and leaves others", async () => {
  const a = await seedOrg("a");
  const b = await seedOrg("b");
  const keep = await seedInvoice(a.store.id, "KEEP-1");
  const drop1 = await seedInvoice(a.store.id, "DROP-1");
  const drop2 = await seedInvoice(a.store.id, "DROP-2");
  const other = await seedInvoice(b.store.id, "OTHER-1");

  const result = await deleteInvoicesForOrg({
    orgId: a.org.id,
    invoiceIds: [drop1.id, drop2.id, other.id, "not-a-number"],
  });
  assert.equal(result.deleted, 2);
  assert.deepEqual(result.ids.sort((x, y) => x - y), [drop1.id, drop2.id].sort((x, y) => x - y));

  const remaining = (
    await query("SELECT id FROM invoices WHERE id = ANY($1::int[]) ORDER BY id", [
      [keep.id, drop1.id, drop2.id, other.id],
    ])
  ).rows.map((row) => row.id);
  assert.deepEqual(remaining, [keep.id, other.id].sort((x, y) => x - y));

  const orphanItems = (
    await query("SELECT id FROM invoice_items WHERE invoice_id = ANY($1::int[])", [[drop1.id, drop2.id]])
  ).rows;
  assert.equal(orphanItems.length, 0);

  await query("DELETE FROM organizations WHERE id = ANY($1::int[])", [[a.org.id, b.org.id]]);
});

test("bulk delete rejects an empty selection", async () => {
  await assert.rejects(() => deleteInvoicesForOrg({ orgId: 1, invoiceIds: [] }), /at least one invoice/);
});

test("bulk delete does not remove invoices that belong to another organization", async () => {
  const a = await seedOrg("x");
  const b = await seedOrg("y");
  const foreign = await seedInvoice(b.store.id, "FOREIGN");
  await assert.rejects(
    () => deleteInvoicesForOrg({ orgId: a.org.id, invoiceIds: [foreign.id] }),
    /None of those invoices were found/
  );
  const still = (await query("SELECT id FROM invoices WHERE id = $1", [foreign.id])).rows;
  assert.equal(still.length, 1);
  await query("DELETE FROM organizations WHERE id = ANY($1::int[])", [[a.org.id, b.org.id]]);
});

test.after(async () => {
  await pool.end();
});
