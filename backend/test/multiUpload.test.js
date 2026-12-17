import test from "node:test";
import assert from "node:assert/strict";
import fs from "fs/promises";
import {
  fileFromBase64,
  deduplicateInvoiceItems,
  invoiceItemDedupeKey,
  processAppendPages,
  processMultiPageInvoice,
} from "../services/invoiceService.js";
import { suggestCandidates } from "../services/upcMatcher.js";
import { sizeFromText } from "../scripts/fillMexicanSizes.js";
import { pool, query } from "../lib/db.js";

const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test("suggests a near match only at 80% confidence or higher", () => {
  const strong = suggestCandidates({
    fuseResults: [
      { item: { upc: "000000000001", item_name: "Jumex Mango", brand: "Jumex", size: "500ml" }, score: 0.15 },
      { item: { upc: "072878122504", item_name: "Jumex Mango Nectar 11.3oz", brand: "Jumex", size: "11.3oz" }, score: 0.4 },
    ],
    printedSize: "16.9oz",
    originalName: "JUMEX LATA MANGO 12X16.9oz",
  });
  assert.equal(strong.length, 1);
  assert.equal(strong[0].upc, "000000000001");
  assert.ok(strong[0].confidence >= 0.8);

  const weak = suggestCandidates({
    products: [{ upc: "000000000001", item_name: "Jumex Mango", brand: "Jumex", size: null }],
    printedSize: "16.9oz",
    originalName: "JUMEX LATA MANGO 12X16.9oz",
  });
  assert.deepEqual(weak, []);
});

test("rewrites European liter commas from Go-UPC size strings", () => {
  assert.equal(sizeFromText("0,37l"), "370ml");
  assert.equal(sizeFromText("0.473L"), "473ml");
  assert.equal(sizeFromText("1,5L"), "1.5L");
  assert.equal(sizeFromText("12.5 oz"), "12.5oz");
});

test("dedupe key keeps 11.3oz Jumex lata apart from 16.9oz", () => {
  const can = invoiceItemDedupeKey({
    item_name: "JUMEX LATA MANGO 12X11.3oz",
    size: "11.3oz",
    bulk_format: "12x11.3oz",
  });
  const bottle = invoiceItemDedupeKey({
    item_name: "JUMEX LATA MANGO 12X16.9oz",
    size: "16.9oz",
    bulk_format: "12x16.9oz",
  });
  assert.notEqual(can, bottle);
});

test("merges the same product that appears on two invoice pages", () => {
  const merged = deduplicateInvoiceItems([
    {
      item_name: "JUMEX LATA MANGO 12X16.9oz",
      size: "16.9oz",
      bulk_format: "12x16.9oz",
      quantity: 1,
      unit_price: 8.00,
      extended_price: 8.00,
    },
    {
      item_name: "JUMEX LATA MANGO 12X16.9oz",
      size: "16.9oz",
      bulk_format: "12x16.9oz",
      quantity: 2,
      unit_price: 8.00,
      extended_price: 16.00,
    },
    {
      item_name: "JUMEX LATA MANGO 12X11.3oz",
      size: "11.3oz",
      bulk_format: "12x11.3oz",
      quantity: 1,
      unit_price: 14.5,
      extended_price: 14.5,
    },
  ]);
  assert.equal(merged.length, 2);
  const sixteen = merged.find((item) => item.size === "16.9oz");
  const eleven = merged.find((item) => item.size === "11.3oz");
  assert.equal(sixteen.quantity, 3);
  assert.equal(sixteen.extended_price, 24.00);
  assert.equal(eleven.quantity, 1);
});

test("multi-page upload creates one invoice, stores each file, and merges lines", async () => {
  const slug = `multi-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
  const org = (await query("INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING *", ["Multi page org", slug]))
    .rows[0];
  const store = (
    await query("INSERT INTO stores (organization_id, name, subscription_status) VALUES ($1, $2, 'active') RETURNING *", [
      org.id,
      "Multi page store",
    ])
  ).rows[0];
  const page1 = await fileFromBase64(PNG_1X1, "image/png", "invoice_page1.jpg");
  const page2 = await fileFromBase64(PNG_1X1, "image/png", "invoice_page2.jpg");
  const page3 = await fileFromBase64(PNG_1X1, "image/png", "invoice_page3.jpg");
  const page4 = await fileFromBase64(PNG_1X1, "image/png", "invoice_page4.jpg");

  const mango169 = {
    item_name: "JUMEX LATA MANGO 12X16.9oz",
    size: "16.9oz",
    bulk_format: "12x16.9oz",
    quantity: 1,
    unit_price: 8.00,
    extended_price: 8.00,
  };
  const mango113 = {
    item_name: "JUMEX LATA MANGO 12X11.3oz",
    size: "11.3oz",
    bulk_format: "12x11.3oz",
    quantity: 1,
    unit_price: 14.5,
    extended_price: 14.5,
  };

  const result = await processMultiPageInvoice({
    org,
    store,
    user: { id: null },
    files: [page1, page2, page3, page4],
    metadata: {
      supplier_name: "ABC WHOLESALE",
      invoice_number: "INV-2024-10234",
      invoice_date: "2024-10-15",
    },
    extractPageFn: async (file) => ({
      extracted: {
        supplier_name: "ABC WHOLESALE",
        invoice_number: "INV-2024-10234",
        invoice_date: "2024-10-15",
        items: String(file.filename).includes("page4") ? [mango169] : [mango169, mango113],
      },
      stored: { url: null },
      buffer: await fs.readFile(file.path),
    }),
  });

  assert.equal(result.pages_processed, 4);
  assert.equal(result.invoice.invoice_number, "INV-2024-10234");
  assert.equal(result.invoice.supplier_name, "ABC WHOLESALE");

  const files = (await query("SELECT filename, page_number FROM invoice_files WHERE invoice_id = $1 ORDER BY page_number", [
    result.invoice.id,
  ])).rows;
  assert.equal(files.length, 4);
  assert.deepEqual(
    files.map((row) => row.page_number),
    [1, 2, 3, 4]
  );

  const items = (await query("SELECT item_name, product_size, quantity FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [
    result.invoice.id,
  ])).rows;
  assert.equal(items.length, 2);
  const sixteen = items.find((item) => /16\.9/.test(String(item.product_size || item.item_name)));
  const eleven = items.find((item) => /11\.3/.test(String(item.product_size || item.item_name)));
  assert.equal(Number(sixteen.quantity), 4);
  assert.equal(Number(eleven.quantity), 3);

  await query("DELETE FROM invoices WHERE id = $1", [result.invoice.id]);
  await query("DELETE FROM analytics_events WHERE organization_id = $1", [org.id]).catch(() => {});
  await query("DELETE FROM audit_logs WHERE organization_id = $1", [org.id]).catch(() => {});
  await query("DELETE FROM stores WHERE id = $1", [store.id]);
  await query("DELETE FROM organizations WHERE id = $1", [org.id]);
  await fs.unlink(page1.path).catch(() => {});
  await fs.unlink(page2.path).catch(() => {});
  await fs.unlink(page3.path).catch(() => {});
  await fs.unlink(page4.path).catch(() => {});
});

test("multi-page extract runs pages in parallel", async () => {
  let concurrent = 0;
  let maxConcurrent = 0;
  const files = await Promise.all([
    fileFromBase64(PNG_1X1, "image/png", "p1.jpg"),
    fileFromBase64(PNG_1X1, "image/png", "p2.jpg"),
    fileFromBase64(PNG_1X1, "image/png", "p3.jpg"),
    fileFromBase64(PNG_1X1, "image/png", "p4.jpg"),
  ]);
  const slug = `par-${Date.now()}`;
  const org = (await query("INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING *", ["Parallel org", slug]))
    .rows[0];
  const store = (
    await query("INSERT INTO stores (organization_id, name, subscription_status) VALUES ($1, $2, 'active') RETURNING *", [
      org.id,
      "Parallel store",
    ])
  ).rows[0];
  await processMultiPageInvoice({
    org,
    store,
    user: { id: null },
    files,
    extractPageFn: async (file) => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise((resolve) => setTimeout(resolve, 80));
      concurrent -= 1;
      return {
        extracted: { supplier_name: "ABC", items: [{ item_name: `LINE ${file.filename}`, size: "16.9oz", quantity: 1 }] },
        stored: { url: null },
        buffer: await fs.readFile(file.path),
      };
    },
  });
  assert.ok(maxConcurrent > 1, `expected overlapping page reads, got ${maxConcurrent}`);
  await query("DELETE FROM invoices WHERE store_id = $1", [store.id]);
  await query("DELETE FROM analytics_events WHERE store_id = $1 OR organization_id = $2", [store.id, org.id]).catch(() => {});
  await query("DELETE FROM audit_logs WHERE organization_id = $1", [org.id]).catch(() => {});
  await query("DELETE FROM stores WHERE id = $1", [store.id]);
  await query("DELETE FROM organizations WHERE id = $1", [org.id]);
  await Promise.all(files.map((file) => fs.unlink(file.path).catch(() => {})));
});

test("stub invoice insert allows a null supplier on text and varchar columns", async () => {
  const slug = `stub-${Date.now()}`;
  const org = (await query("INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING *", ["Stub org", slug])).rows[0];
  const store = (
    await query("INSERT INTO stores (organization_id, name, subscription_status) VALUES ($1, $2, 'active') RETURNING *", [
      org.id,
      "Stub store",
    ])
  ).rows[0];
  await assert.rejects(
    () =>
      query(
        `INSERT INTO invoices (
           store_id, supplier, supplier_name, items, subtotal, tax_amount, total_amount, processing_status
         )
         VALUES ($1,$2,$2,'[]'::jsonb,0,0,0,'processing') RETURNING *`,
        [store.id, null]
      ),
    (err) => /inconsistent types deduced for parameter \$2/i.test(String(err.message))
  );
  const invoice = (
    await query(
      `INSERT INTO invoices (
         store_id, supplier, supplier_name, items, subtotal, tax_amount, total_amount, processing_status
       )
       VALUES ($1,$2::text,$3::varchar,'[]'::jsonb,0,0,0,'processing') RETURNING *`,
      [store.id, null, null]
    )
  ).rows[0];
  assert.equal(invoice.processing_status, "processing");
  await query("DELETE FROM invoices WHERE id = $1", [invoice.id]);
  await query("DELETE FROM stores WHERE id = $1", [store.id]);
  await query("DELETE FROM organizations WHERE id = $1", [org.id]);
});

test("append pages extract runs in parallel and keeps existing lines", async () => {
  let concurrent = 0;
  let maxConcurrent = 0;
  const files = await Promise.all([
    fileFromBase64(PNG_1X1, "image/png", "a1.jpg"),
    fileFromBase64(PNG_1X1, "image/png", "a2.jpg"),
  ]);
  const extra = await Promise.all([
    fileFromBase64(PNG_1X1, "image/png", "a3.jpg"),
    fileFromBase64(PNG_1X1, "image/png", "a4.jpg"),
  ]);
  const slug = `append-${Date.now()}`;
  const org = (await query("INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING *", ["Append org", slug]))
    .rows[0];
  const store = (
    await query("INSERT INTO stores (organization_id, name, subscription_status) VALUES ($1, $2, 'active') RETURNING *", [
      org.id,
      "Append store",
    ])
  ).rows[0];
  const created = await processMultiPageInvoice({
    org,
    store,
    user: { id: null },
    files,
    extractPageFn: async (file) => ({
      extracted: {
        supplier_name: "ABC",
        items: [{ item_name: `LINE ${file.filename}`, size: "16.9oz", quantity: 1, unit_price: 1, extended_price: 1 }],
      },
      stored: { url: null },
      buffer: await fs.readFile(file.path),
    }),
  });
  const appended = await processAppendPages({
    org,
    store,
    user: { id: null },
    invoiceId: created.invoice.id,
    files: extra,
    extractPageFn: async (file) => {
      concurrent += 1;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise((resolve) => setTimeout(resolve, 80));
      concurrent -= 1;
      return {
        extracted: {
          supplier_name: "ABC",
          items: [{ item_name: `LINE ${file.filename}`, size: "12oz", quantity: 1, unit_price: 2, extended_price: 2 }],
        },
        stored: { url: null },
        buffer: await fs.readFile(file.path),
      };
    },
  });
  assert.ok(maxConcurrent > 1, `expected overlapping append reads, got ${maxConcurrent}`);
  assert.ok(appended.items.length >= 3);
  await query("DELETE FROM invoices WHERE store_id = $1", [store.id]);
  await query("DELETE FROM analytics_events WHERE store_id = $1 OR organization_id = $2", [store.id, org.id]).catch(() => {});
  await query("DELETE FROM audit_logs WHERE organization_id = $1", [org.id]).catch(() => {});
  await query("DELETE FROM stores WHERE id = $1", [store.id]);
  await query("DELETE FROM organizations WHERE id = $1", [org.id]);
  await Promise.all([...files, ...extra].map((file) => fs.unlink(file.path).catch(() => {})));
});

test.after(async () => {
  await pool.end();
});
