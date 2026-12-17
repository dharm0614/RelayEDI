import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { query } from "../lib/db.js";
import { extractInvoiceFromImage } from "./claudeVision.js";
import { matchInvoiceItems } from "./upcMatcher.js";
import { resolveMatchingScope } from "./matchingRulesService.js";
import { storeInvoiceImage } from "./s3Service.js";
import { parseDigitalInvoiceBuffer } from "./digitalInvoiceExtract.js";
import { enqueueWebhook } from "./webhookService.js";
import { trackEvent } from "./auditAnalytics.js";
import { writeAudit } from "../middleware/audit.js";
import { buildInvoiceCsv } from "./csvExport.js";
import { publicInvoice, publicItem } from "./invoicePresenter.js";
import { parseAndCalculatePricing } from "./bulkPricingService.js";
import { extractSize, hydrateItemSizes, resolveProductSize } from "./sizeExtractorService.js";
import { clipText } from "../utils/text.js";
import { applySupplierGuard, sanitizeSupplierName } from "../lib/supplierName.js";
import { AppError } from "../utils/errors.js";
import { userVisibleExtractError } from "../utils/extractErrors.js";
import { enqueueJob } from "./cacheService.js";

const uploadsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../uploads");
const EXTRACT_CONCURRENCY = Math.max(1, Number(process.env.INVOICE_EXTRACT_CONCURRENCY) || 4);
const runningJobs = new Map();

export async function fileFromBase64(image, mediaType = "image/jpeg", originalname) {
  const raw = String(image || "").replace(/^data:[^;]+;base64,/, "");
  if (!raw) throw new Error("image base64 is required.");
  const buffer = Buffer.from(raw, "base64");
  if (!buffer.length) throw new Error("image base64 is invalid.");
  await fs.mkdir(uploadsDir, { recursive: true });
  const ext = mediaType.includes("png") ? "png" : mediaType.includes("pdf") ? "pdf" : mediaType.includes("tiff") ? "tiff" : "jpg";
  const storedName = `invoice-${Date.now()}-${Math.round(Math.random() * 1e6)}.${ext}`;
  const dest = path.join(uploadsDir, storedName);
  await fs.writeFile(dest, buffer);
  const filename = originalname || storedName;
  return { path: dest, filename, mimetype: mediaType, originalname: filename };
}

function foldDedupe(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function invoiceItemDedupeKey(item) {
  const name = foldDedupe(item?.item_name || item?.product_name);
  const size = foldDedupe(item?.size || item?.product_size || extractSize(item?.item_name || item?.product_name) || "").replace(
    /\s+/g,
    ""
  );
  const bulk = foldDedupe(item?.bulk_format).replace(/\s+/g, "");
  return `${name}|${size}|${bulk}`;
}

export function deduplicateInvoiceItems(items) {
  const map = new Map();
  for (const item of items || []) {
    const key = invoiceItemDedupeKey(item);
    if (!key.split("|")[0]) continue;
    if (map.has(key)) {
      const existing = map.get(key);
      const quantity = Number(existing.quantity || 0) + Number(item.quantity || 0);
      const extended =
        Number(existing.extended_price ?? existing.total_price ?? 0) + Number(item.extended_price ?? item.total_price ?? 0);
      existing.quantity = quantity;
      existing.case_quantity = quantity;
      existing.extended_price = extended;
      existing.total_price = extended;
      if (!existing.bulk_format && item.bulk_format) existing.bulk_format = item.bulk_format;
      if (!existing.size && item.size) existing.size = item.size;
    } else {
      map.set(key, { ...item });
    }
  }
  return Array.from(map.values());
}

async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await fn(items[index], index);
    }
  }
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length || 1) }, () => worker());
  await Promise.all(workers);
  return out;
}

function partyFrom(org, store, user) {
  return {
    storeName: store?.name,
    orgName: org?.name,
    userStoreName: user?.store_name,
  };
}

function pickInvoiceHeader(extractedPages, metadata = {}, party = {}) {
  const pages = (extractedPages || []).filter(Boolean);
  const first = pages[0] || {};
  const withNumber = pages.find((page) => page.invoice_number) || first;
  const rawSupplier = metadata.supplier_name || withNumber.supplier_name || first.supplier_name || null;
  return {
    supplier_name: sanitizeSupplierName(rawSupplier, party, {
      address: first.supplier_address || withNumber.supplier_address,
      notes: first.notes || withNumber.notes,
      customerName: first.customer_name || withNumber.customer_name,
    }),
    supplier_address: first.supplier_address || withNumber.supplier_address || null,
    supplier_phone: first.supplier_phone || withNumber.supplier_phone || null,
    supplier_tax_id: first.supplier_tax_id || withNumber.supplier_tax_id || null,
    invoice_number: metadata.invoice_number || withNumber.invoice_number || first.invoice_number || null,
    invoice_date: metadata.invoice_date || withNumber.invoice_date || first.invoice_date || null,
    po_number: first.po_number || withNumber.po_number || null,
    payment_terms: first.payment_terms || withNumber.payment_terms || null,
    notes: first.notes || withNumber.notes || null,
    subtotal: first.subtotal,
    tax_amount: first.tax_amount,
    total_amount: first.total_amount,
  };
}

async function itemRows(matched) {
  return Promise.all(
    (matched || []).map(async (item) => {
      const match = item.match || {};
      const quantity = Number(item.quantity) || 0;
      const unitPrice = Number(item.unit_price) || 0;
      const extended = Number(item.extended_price ?? item.total_price) || quantity * unitPrice;
      const pricing = await parseAndCalculatePricing({
        productName: item.item_name,
        bulkFormat: item.bulk_format || item.pack_size || match.pack_size,
        totalPrice: extended,
        quantity,
        matchedUpc: item.upc || match.upc,
        unitPrice,
        unitOfMeasure: item.unit_of_measure || item.pack_size || match.pack_size,
        extractedUnitsPerCase: item.units_per_case,
      });
      const productSize = await resolveProductSize({
        productName: item.item_name,
        extractedSize: item.size,
        matchedUpc: item.upc || match.upc,
        catalog: match,
      });
      return {
        item_name: item.item_name,
        product_size: productSize,
        sku: clipText(item.sku, 80),
        quantity: pricing.case_quantity || quantity,
        unit_price: pricing.case_cost || unitPrice,
        total_price: pricing.extended_price || extended,
        extended_price: pricing.extended_price || extended,
        tax_amount: Number(item.tax ?? item.tax_amount) || 0,
        unit_of_measure: clipText(item.unit_of_measure || item.pack_size || match.pack_size, 80),
        supplier: item.supplier,
        pack_size: item.pack_size || match.pack_size,
        matched_upc: clipText(match.upc || item.upc, 32),
        match_score: item.confidence ?? match.confidence,
        brand: item.brand || match.brand,
        category: item.category || match.category,
        match_method: item.match_method || match.match_method,
        match_note: match.match_note || null,
        bulk_format: pricing.bulk_format,
        units_per_case: pricing.units_per_case,
        case_quantity: pricing.case_quantity,
        case_cost: pricing.case_cost,
        per_unit_price: pricing.per_unit_price,
        total_units: pricing.total_units,
        suggested_retail_price:
          item.unit_retail != null && Number.isFinite(Number(item.unit_retail)) && Number(item.unit_retail) > 0
            ? Number(item.unit_retail)
            : null,
        dept_code: item.dept_code || null,
        pricing_source: pricing.pricing_source,
        package_mismatch: pricing.package_mismatch,
        expected_units_per_case: pricing.expected_units_per_case,
        match_candidates: Array.isArray(match.candidates) ? match.candidates : [],
      };
    })
  );
}

function itemRowParams(invoiceId, row) {
  return [
    invoiceId,
    row.item_name,
    row.product_size,
    row.sku,
    row.quantity,
    row.unit_price,
    row.total_price,
    row.extended_price,
    row.tax_amount,
    row.unit_of_measure,
    row.matched_upc,
    row.match_score,
    row.brand,
    row.category,
    row.pack_size,
    row.supplier,
    row.match_method,
    row.bulk_format,
    row.units_per_case,
    row.case_quantity,
    row.case_cost,
    row.per_unit_price,
    row.total_units,
    row.suggested_retail_price,
    row.dept_code,
    row.pricing_source,
    row.package_mismatch,
    row.expected_units_per_case,
    JSON.stringify(row.match_candidates || []),
    row.match_note || null,
  ];
}

async function insertItemRows(invoiceId, rows) {
  if (!rows.length) return;
  const cols = 30;
  const chunkSize = 40;
  for (let start = 0; start < rows.length; start += chunkSize) {
    const chunk = rows.slice(start, start + chunkSize);
    const params = [];
    const values = chunk.map((row, index) => {
      const offset = index * cols;
      params.push(...itemRowParams(invoiceId, row));
      const placeholders = Array.from({ length: cols }, (_, col) => {
        const n = offset + col + 1;
        return col === 28 ? `$${n}::jsonb` : `$${n}`;
      });
      return `(${placeholders.join(",")})`;
    });
    await query(
      `INSERT INTO invoice_items (
         invoice_id, item_name, product_size, sku, quantity, unit_price, total_price, extended_price, tax_amount,
         unit_of_measure, matched_upc, match_score, brand, category, pack_size, supplier, match_method,
         bulk_format, units_per_case, case_quantity, case_cost, per_unit_price, total_units, suggested_retail_price,
         dept_code, pricing_source, package_mismatch, expected_units_per_case, match_candidates, match_note
       )
       VALUES ${values.join(",")}`,
      params
    );
  }
}

async function extractPage(file, party = {}) {
  const buffer = await fs.readFile(file.path);
  const stored = await storeInvoiceImage({
    buffer,
    filename: file.filename || file.originalname,
    contentType: file.mimetype,
  });
  const extracted = await extractInvoiceFromImage({
    base64: buffer.toString("base64"),
    mediaType: file.mimetype || "image/jpeg",
    buffer,
    storeName: party.storeName,
    orgName: party.orgName,
  });
  return { extracted, stored, buffer };
}

async function extractReprocessPage(file, party = {}) {
  const buffer = await fs.readFile(file.path);
  const digital = await parseDigitalInvoiceBuffer({
    buffer,
    mediaType: file.mimetype || file.mime_type,
  }).catch(() => null);
  if (digital?.items?.length) {
    return { extracted: applySupplierGuard(digital, party), stored: { url: null }, buffer };
  }
  return extractPage(file, party);
}

async function matchingOptions(org, metadata = {}, invoice = null, supplierName = null) {
  const scope = await resolveMatchingScope({
    org,
    invoice,
    metadata,
    supplierName: supplierName || metadata.supplier_name || invoice?.supplier_name || invoice?.supplier,
  });
  const distributorIds = [
    ...(Array.isArray(scope.prefs?.enabled_supplier_ids) ? scope.prefs.enabled_supplier_ids : []),
    scope.detected?.id,
  ]
    .map((id) => Number(id))
    .filter((id) => Number.isInteger(id) && id > 0);
  return {
    scope,
    matchOpts: {
      liveRemote: false,
      category: scope.category,
      region: scope.region,
      organizationId: org?.id || null,
      distributorIds: distributorIds.length ? distributorIds : undefined,
    },
  };
}

async function persistMatchingScope(invoiceId, scope) {
  if (!invoiceId || !scope) return;
  await query(`UPDATE invoices SET product_category = $2, matching_region = $3 WHERE id = $1`, [
    invoiceId,
    scope.category || null,
    scope.region || null,
  ]).catch(() => {});
}

async function extractMatchedRows(file, org = null, metadata = {}, store = null, user = null) {
  const party = partyFrom(org, store, user);
  const { extracted, stored, buffer } = await extractPage(file, party);
  const supplierName = sanitizeSupplierName(extracted?.supplier_name, party, {
    address: extracted?.supplier_address,
    notes: extracted?.notes,
    customerName: extracted?.customer_name,
  });
  if (extracted) extracted.supplier_name = supplierName;
  const { matchOpts, scope } = await matchingOptions(org, metadata, null, supplierName);
  const matched = await matchInvoiceItems(extracted.items, matchOpts);
  const rows = await itemRows(matched);
  return { extracted, matched, rows, stored, buffer, scope };
}

async function persistInvoiceFile(invoiceId, file, buffer, { pageNumber = null, fileUrl = null, userId = null } = {}) {
  if (!invoiceId || !buffer?.length) return;
  await query(
    `INSERT INTO invoice_files (invoice_id, filename, mime_type, bytes, page_number, file_url, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      invoiceId,
      file.filename || file.originalname || "invoice.jpg",
      file.mimetype || "image/jpeg",
      buffer,
      pageNumber,
      fileUrl,
      userId || null,
    ]
  );
}

async function nextPageNumber(invoiceId) {
  const { rows } = await query(
    `SELECT COALESCE(MAX(page_number), 0)::int AS n FROM invoice_files WHERE invoice_id = $1`,
    [invoiceId]
  );
  return (rows[0]?.n || 0) + 1;
}

async function filesFromDatabase(invoiceId, { fromPage } = {}) {
  const params = [invoiceId];
  let sql = `SELECT filename, mime_type, bytes, page_number FROM invoice_files WHERE invoice_id = $1`;
  if (fromPage != null) {
    sql += ` AND COALESCE(page_number, 0) >= $2`;
    params.push(fromPage);
  }
  sql += ` ORDER BY page_number NULLS LAST, id`;
  const stored = await query(sql, params).catch(() => ({ rows: [] }));
  const files = [];
  for (const row of stored.rows) {
    if (!row.bytes) continue;
    await fs.mkdir(uploadsDir, { recursive: true });
    const filename = row.filename || `invoice-${invoiceId}-${files.length + 1}.jpg`;
    const dest = path.join(uploadsDir, filename);
    await fs.writeFile(dest, row.bytes);
    files.push({
      path: dest,
      filename,
      mimetype: row.mime_type || "image/jpeg",
      page_number: row.page_number,
    });
  }
  return files;
}

export async function processInvoiceUpload({ org, store, user, file }) {
  const { extracted, matched, rows, stored, buffer, scope } = await extractMatchedRows(file, org, {}, store, user);
  const lineTotal = rows.reduce((sum, row) => sum + Number(row.extended_price || 0), 0);
  const taxTotal = Number(extracted.tax_amount) || rows.reduce((sum, row) => sum + Number(row.tax_amount || 0), 0);
  const subtotal = Number(extracted.subtotal) || lineTotal;
  const total = Number(extracted.total_amount) || subtotal + taxTotal;

  const invoice = (
    await query(
      `INSERT INTO invoices (
         store_id, supplier, supplier_name, supplier_address, supplier_phone, supplier_tax_id,
         invoice_number, invoice_date, po_number, payment_terms, notes,
         items, subtotal, tax_amount, total_amount, image_url, image_urls
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17::jsonb) RETURNING *`,
      [
        store.id,
        clipText(extracted.supplier_name, 500),
        clipText(extracted.supplier_name, 500),
        extracted.supplier_address,
        clipText(extracted.supplier_phone, 80),
        clipText(extracted.supplier_tax_id, 120),
        clipText(extracted.invoice_number, 120),
        extracted.invoice_date,
        clipText(extracted.po_number, 200),
        clipText(extracted.payment_terms, 500),
        extracted.notes,
        JSON.stringify(matched),
        subtotal,
        taxTotal,
        total,
        stored.url,
        JSON.stringify(stored.url ? [stored.url] : []),
      ]
    )
  ).rows[0];

  await insertItemRows(invoice.id, rows);
  await persistMatchingScope(invoice.id, scope);
  await persistInvoiceFile(invoice.id, file, buffer, { pageNumber: 1, fileUrl: stored.url, userId: user?.id });

  const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [invoice.id])).rows;
  await hydrateItemSizes(items);
  await trackEvent("invoice_uploaded", {
    organizationId: org.id,
    storeId: store.id,
    userId: user?.id,
    metadata: { invoice_id: invoice.id, item_count: items.length, store_name: store.name },
  });
  await trackEvent("upc_matched", {
    organizationId: org.id,
    storeId: store.id,
    userId: user?.id,
    metadata: {
      invoice_id: invoice.id,
      matched: items.filter((i) => i.matched_upc).length,
      total: items.length,
    },
  });
  await writeAudit({
    orgId: org.id,
    userId: user?.id,
    action: "invoice_uploaded",
    resourceId: invoice.id,
    metadata: { store_id: store.id },
  });
  await enqueueWebhook(org.id, "invoice_processed", { invoice_id: invoice.id, store_id: store.id });
  await enqueueWebhook(org.id, "upc_matched", { invoice_id: invoice.id, store_id: store.id });
  await queueGapFill(invoice.id, items);

  return {
    invoice: publicInvoice(invoice, items),
    items: items.map(publicItem),
    extraction_source: extracted.source,
    storage: stored,
  };
}

export async function processMultiPageInvoice({
  org,
  store,
  user,
  files,
  metadata = {},
  extractPageFn,
  invoiceId = null,
  skipPersistFiles = false,
}) {
  if (!files?.length) throw new AppError("Add at least one photo or PDF of this invoice.", 400);
  const startedMs = Date.now();
  console.log(
    `Extracting invoice ${invoiceId || "new"} (${files.length} page${files.length === 1 ? "" : "s"}; ${files
      .map((file) => file.filename || file.originalname || "page")
      .join(", ")})`
  );
  const party = partyFrom(org, store, user);
  const runExtract = (file) => (extractPageFn || extractPage)(file, party);
  const extractedPages = await mapPool(files, EXTRACT_CONCURRENCY, (file) => runExtract(file));
  const pages = extractedPages.map((extractedPage, index) => ({
    file: files[index],
    pageNumber: index + 1,
    ...extractedPage,
  }));

  const allItems = pages.flatMap((page) => page.extracted?.items || []);
  const deduped = deduplicateInvoiceItems(allItems);
  const supplierHint = sanitizeSupplierName(
    metadata.supplier_name || pages.find((page) => page.extracted?.supplier_name)?.extracted?.supplier_name,
    partyFrom(org, store, user),
    {
      address: pages[0]?.extracted?.supplier_address,
      notes: pages[0]?.extracted?.notes,
      customerName: pages[0]?.extracted?.customer_name,
    }
  );
  const { matchOpts, scope } = await matchingOptions(org, metadata, null, supplierHint);
  const matched = await matchInvoiceItems(deduped, matchOpts);
  const rows = await itemRows(matched);
  const header = pickInvoiceHeader(
    pages.map((page) => page.extracted),
    metadata,
    partyFrom(org, store, user)
  );
  const lineTotal = rows.reduce((sum, row) => sum + Number(row.extended_price || 0), 0);
  const taxTotal = Number(header.tax_amount) || rows.reduce((sum, row) => sum + Number(row.tax_amount || 0), 0);
  const subtotal = Number(header.subtotal) || lineTotal;
  const total = Number(header.total_amount) || subtotal + taxTotal;
  const urls = pages.map((page) => page.stored?.url).filter(Boolean);

  const values = [
    store.id,
    clipText(header.supplier_name, 500),
    clipText(header.supplier_name, 500),
    header.supplier_address,
    clipText(header.supplier_phone, 80),
    clipText(header.supplier_tax_id, 120),
    clipText(header.invoice_number, 120),
    header.invoice_date,
    clipText(header.po_number, 200),
    clipText(header.payment_terms, 500),
    header.notes,
    JSON.stringify(matched),
    subtotal,
    taxTotal,
    total,
    urls[0] || null,
    JSON.stringify(urls),
  ];

  let invoice;
  if (invoiceId) {
    await query("DELETE FROM invoice_items WHERE invoice_id = $1", [invoiceId]);
    invoice = (
      await query(
        `UPDATE invoices SET
           supplier = $2::text, supplier_name = $3::varchar, supplier_address = $4, supplier_phone = $5, supplier_tax_id = $6,
           invoice_number = $7, invoice_date = $8, po_number = $9, payment_terms = $10, notes = $11,
           items = $12::jsonb, subtotal = $13, tax_amount = $14, total_amount = $15, image_url = COALESCE($16, image_url),
           image_urls = $17::jsonb, processing_status = 'processing', processing_error = NULL
         WHERE id = $18 AND store_id = $1
         RETURNING *`,
        [...values, invoiceId]
      )
    ).rows[0];
  } else {
    invoice = (
      await query(
        `INSERT INTO invoices (
           store_id, supplier, supplier_name, supplier_address, supplier_phone, supplier_tax_id,
           invoice_number, invoice_date, po_number, payment_terms, notes,
           items, subtotal, tax_amount, total_amount, image_url, image_urls, processing_status
         )
         VALUES ($1,$2::text,$3::varchar,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17::jsonb,'processing') RETURNING *`,
        values
      )
    ).rows[0];
  }

  if (!skipPersistFiles) {
    if (!invoice) {
      console.warn(`Invoice ${invoiceId} was deleted during extract; skipping save.`);
      return { invoice: null, items: [], skipped: true };
    }
    await Promise.all(
      pages.map((page) =>
        persistInvoiceFile(invoice.id, page.file, page.buffer, {
          pageNumber: page.pageNumber,
          fileUrl: page.stored?.url,
          userId: user?.id,
        })
      )
    );
  }
  if (!invoice) {
    console.warn(`Invoice ${invoiceId} was deleted during extract; skipping save.`);
    return { invoice: null, items: [], skipped: true };
  }
  await insertItemRows(invoice.id, rows);
  await persistMatchingScope(invoice.id, scope);
  invoice = (
    await query(
      `UPDATE invoices SET processing_status = 'ready', processing_error = NULL WHERE id = $1 RETURNING *`,
      [invoice.id]
    )
  ).rows[0];
  if (!invoice) {
    console.warn(`Invoice ${invoiceId} was deleted during extract; skipping save.`);
    return { invoice: null, items: [], skipped: true };
  }

  const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [invoice.id])).rows;
  await hydrateItemSizes(items);
  await trackEvent("invoice_uploaded", {
    organizationId: org.id,
    storeId: store.id,
    userId: user?.id,
    metadata: { invoice_id: invoice.id, item_count: items.length, store_name: store.name, pages: files.length },
  });
  await trackEvent("upc_matched", {
    organizationId: org.id,
    storeId: store.id,
    userId: user?.id,
    metadata: {
      invoice_id: invoice.id,
      matched: items.filter((item) => item.matched_upc).length,
      total: items.length,
    },
  });
  await writeAudit({
    orgId: org.id,
    userId: user?.id,
    action: "invoice_uploaded",
    resourceId: invoice.id,
    metadata: { store_id: store.id, pages: files.length },
  });
  await enqueueWebhook(org.id, "invoice_processed", { invoice_id: invoice.id, store_id: store.id });
  await enqueueWebhook(org.id, "upc_matched", { invoice_id: invoice.id, store_id: store.id });
  await queueGapFill(invoice.id, items);
  console.log(
    `Finished invoice ${invoice.id} in ${Date.now() - startedMs}ms (${items.length} lines, ${files.length} pages)`
  );

  return {
    invoice: publicInvoice(invoice, items),
    items: items.map(publicItem),
    pages_processed: files.length,
    total_items: items.length,
    extraction_source: pages[0]?.extracted?.source,
  };
}

async function queueGapFill(invoiceId, items) {
  const unmatched = (items || []).filter((item) => !String(item.matched_upc || "").trim());
  if (!unmatched.length) return;
  await query(
    `UPDATE invoice_items
     SET gap_status = 'pending_resolution'
     WHERE invoice_id = $1
       AND (matched_upc IS NULL OR btrim(matched_upc) = '')
       AND (gap_status IS NULL OR btrim(gap_status) = '')`,
    [invoiceId]
  ).catch(() => {});
  enqueueJob({ type: "gap_fill", invoice_id: invoiceId }).catch((err) => {
    console.warn("Could not queue gap fill:", err.message);
  });
}

async function markInvoiceFailed(invoiceId, err) {
  await query(`UPDATE invoices SET processing_status = 'failed', processing_error = $2 WHERE id = $1`, [
    invoiceId,
    clipText(userVisibleExtractError(err) || "Could not read those pages.", 500),
  ]);
}

async function runExclusive(invoiceId, fn) {
  const id = Number(invoiceId);
  const prev = runningJobs.get(id);
  const task = (async () => {
    if (prev) await prev.catch(() => {});
    await fn();
  })();
  runningJobs.set(id, task);
  try {
    await task;
  } finally {
    if (runningJobs.get(id) === task) runningJobs.delete(id);
  }
}

function kickInvoiceJob(job, work) {
  enqueueJob({ type: "process_invoice", ...job }).catch((err) => {
    console.warn("Could not queue invoice job:", err.message);
  });
  void runExclusive(job.invoice_id, work).catch(async (err) => {
    console.error("Background invoice extract failed:", err);
    await markInvoiceFailed(job.invoice_id, err);
  });
}

function parseStartHeader(metadata = {}, party = {}) {
  const invoiceNumber = String(metadata.invoice_number || "").trim() || null;
  const invoiceDate = String(metadata.invoice_date || "").trim() || null;
  return {
    supplier_name: sanitizeSupplierName(metadata.supplier_name, party),
    invoice_number: invoiceNumber,
    invoice_date: invoiceDate,
  };
}

export async function startMultiPageInvoice({ org, store, user, files, metadata = {} }) {
  if (!files?.length) throw new AppError("Add at least one photo or PDF of this invoice.", 400);
  const header = parseStartHeader(metadata, partyFrom(org, store, user));
  const supplierName = clipText(header.supplier_name, 500);
  const invoice = (
    await query(
      `INSERT INTO invoices (
         store_id, supplier, supplier_name, invoice_number, invoice_date, items, subtotal, tax_amount, total_amount, processing_status
       )
       VALUES ($1,$2::text,$3::varchar,$4,$5,'[]'::jsonb,0,0,0,'processing') RETURNING *`,
      [store.id, supplierName, supplierName, clipText(header.invoice_number, 120), header.invoice_date]
    )
  ).rows[0];
  const { scope } = await matchingOptions(org, metadata, invoice, supplierName);
  await persistMatchingScope(invoice.id, scope);

  await Promise.all(
    files.map(async (file, index) => {
      const buffer = await fs.readFile(file.path);
      await persistInvoiceFile(invoice.id, file, buffer, {
        pageNumber: index + 1,
        userId: user?.id,
      });
    })
  );

  kickInvoiceJob(
    {
      invoice_id: invoice.id,
      mode: "multi",
      user_id: user?.id || null,
      metadata,
    },
    () =>
      processMultiPageInvoice({
        org,
        store,
        user,
        files,
        metadata,
        invoiceId: invoice.id,
        skipPersistFiles: true,
      })
  );

  return {
    invoice: publicInvoice(invoice, []),
    items: [],
    status: "processing",
    invoice_id: invoice.id,
    pages_queued: files.length,
  };
}

export async function processAppendPages({ org, store, user, invoiceId, files, fromPage = 1, extractPageFn }) {
  const invoice = (await query("SELECT * FROM invoices WHERE id = $1 AND store_id = $2", [invoiceId, store.id])).rows[0];
  if (!invoice) throw new Error("Invoice not found.");
  let workFiles = Array.isArray(files) ? files.filter((file) => file?.path) : [];
  if (!workFiles.length) workFiles = await filesFromDatabase(invoiceId, { fromPage });
  if (!workFiles.length) throw new Error("Add at least one photo or PDF to this invoice.");

  const party = partyFrom(org, store, user);
  const runExtract = (file) => (extractPageFn || extractPage)(file, party);
  const extractedPages = await mapPool(workFiles, EXTRACT_CONCURRENCY, (file) => runExtract(file));
  const urls = Array.isArray(invoice.image_urls) ? [...invoice.image_urls] : [];
  if (invoice.image_url && !urls.includes(invoice.image_url)) urls.unshift(invoice.image_url);
  let mergedItems = Array.isArray(invoice.items) ? [...invoice.items] : [];
  let extraSubtotal = 0;
  let extraTax = 0;
  let added = 0;
  let lastUrl = invoice.image_url || null;
  let supplierName = null;

  const allItems = extractedPages.flatMap((page) => page.extracted?.items || []);
  const { matchOpts, scope } = await matchingOptions(org, {}, invoice, invoice.supplier_name);
  const matched = await matchInvoiceItems(allItems, matchOpts);
  const rows = await itemRows(matched);
  await insertItemRows(invoice.id, rows);
  added = rows.length;
  mergedItems = mergedItems.concat(matched);
  extraSubtotal = rows.reduce((sum, row) => sum + Number(row.extended_price || 0), 0);
  extraTax = extractedPages.reduce((sum, page) => {
    const extracted = page.extracted || {};
    return sum + (Number(extracted.tax_amount) || 0);
  }, 0);
  if (!extraTax) extraTax = rows.reduce((sum, row) => sum + Number(row.tax_amount || 0), 0);
  for (const page of extractedPages) {
    if (page.stored?.url && !urls.includes(page.stored.url)) urls.push(page.stored.url);
    if (page.stored?.url) lastUrl = lastUrl || page.stored.url;
    if (!supplierName && page.extracted?.supplier_name) {
      supplierName = sanitizeSupplierName(page.extracted.supplier_name, party, {
        address: page.extracted.supplier_address,
        notes: page.extracted.notes,
        customerName: page.extracted.customer_name,
      });
    }
  }

  await query(
    `UPDATE invoices SET
       items = $1::jsonb,
       subtotal = COALESCE(subtotal, 0) + $2,
       tax_amount = COALESCE(tax_amount, 0) + $3,
       total_amount = COALESCE(total_amount, 0) + $4,
       image_urls = $5::jsonb,
       image_url = COALESCE(image_url, $6),
       supplier_name = COALESCE(NULLIF(supplier_name, ''), $7),
       supplier = COALESCE(NULLIF(supplier, ''), $7),
       processing_status = 'ready',
       processing_error = NULL
     WHERE id = $8`,
    [
      JSON.stringify(mergedItems),
      extraSubtotal,
      extraTax,
      extraSubtotal + extraTax,
      JSON.stringify(urls),
      lastUrl,
      supplierName,
      invoice.id,
    ]
  );

  await persistMatchingScope(invoice.id, scope);
  const updated = (await query("SELECT * FROM invoices WHERE id = $1", [invoice.id])).rows[0];
  const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [invoice.id])).rows;
  await hydrateItemSizes(items);
  await writeAudit({
    orgId: org.id,
    userId: user?.id,
    action: "invoice_pages_added",
    resourceId: invoice.id,
    metadata: { store_id: store.id, files: workFiles.length, added },
  });
  await queueGapFill(invoice.id, items);
  return {
    invoice: publicInvoice(updated, items),
    items: items.map(publicItem),
    added,
  };
}

export async function startAppendInvoicePages({ org, store, user, invoiceId, files }) {
  const invoice = (await query("SELECT * FROM invoices WHERE id = $1 AND store_id = $2", [invoiceId, store.id])).rows[0];
  if (!invoice) throw new Error("Invoice not found.");
  if (!files?.length) throw new AppError("Add at least one photo or PDF to this invoice.", 400);
  const fromPage = await nextPageNumber(invoice.id);
  await Promise.all(
    files.map(async (file, index) => {
      const buffer = await fs.readFile(file.path);
      await persistInvoiceFile(invoice.id, file, buffer, {
        pageNumber: fromPage + index,
        userId: user?.id,
      });
    })
  );
  await query(`UPDATE invoices SET processing_status = 'processing', processing_error = NULL WHERE id = $1`, [invoice.id]);
  const updated = (await query("SELECT * FROM invoices WHERE id = $1", [invoice.id])).rows[0];
  const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [invoice.id])).rows;

  kickInvoiceJob(
    {
      invoice_id: invoice.id,
      mode: "append",
      from_page: fromPage,
      user_id: user?.id || null,
    },
    () => processAppendPages({ org, store, user, invoiceId: invoice.id, files, fromPage })
  );

  return {
    invoice: publicInvoice({ ...updated, processing_status: "processing" }, items),
    items: items.map(publicItem),
    added: 0,
    pages_queued: files.length,
    status: "processing",
    invoice_id: invoice.id,
  };
}

export async function appendInvoicePages(opts) {
  const started = await startAppendInvoicePages(opts);
  const task = runningJobs.get(Number(started.invoice_id));
  if (task) await task;
  const invoice = (await query("SELECT * FROM invoices WHERE id = $1", [started.invoice_id])).rows[0];
  const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [started.invoice_id])).rows;
  return {
    invoice: publicInvoice(invoice, items),
    items: items.map(publicItem),
    added: items.length,
    invoice_id: started.invoice_id,
  };
}

function localUploadPath(url) {
  const name = String(url || "")
    .split("/")
    .filter(Boolean)
    .pop();
  if (!name) return null;
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "../uploads", name);
}

async function resolveReprocessFiles(invoice, uploaded = []) {
  let files = Array.isArray(uploaded) ? uploaded.filter((file) => file?.path) : [];
  if (!files.length) {
    files = await filesFromDatabase(invoice.id);
  }
  if (!files.length) {
    const urls = [...(Array.isArray(invoice.image_urls) ? invoice.image_urls : []), invoice.image_url].filter(Boolean);
    for (const url of urls) {
      const dest = localUploadPath(url);
      if (!dest) continue;
      try {
        await fs.access(dest);
        const ext = path.extname(dest).toLowerCase();
        const mimetype = ext === ".pdf" ? "application/pdf" : ext === ".png" ? "image/png" : "image/jpeg";
        files.push({ path: dest, filename: path.basename(dest), mimetype });
      } catch {
        // Missing on disk.
      }
    }
  }
  return files;
}

export async function startReprocessInvoice({ org, store, user, invoiceId, files: uploaded = [] }) {
  const invoice = (await query("SELECT * FROM invoices WHERE id = $1 AND store_id = $2", [invoiceId, store.id])).rows[0];
  if (!invoice) throw new Error("Invoice not found.");
  const replacing = Boolean(uploaded?.length);
  let files = await resolveReprocessFiles(invoice, uploaded);
  if (!files.length) throw new Error("The original photo is not on this server. Add the file again to re-read it.");

  if (replacing) {
    await query("DELETE FROM invoice_files WHERE invoice_id = $1", [invoice.id]).catch(() => {});
    await Promise.all(
      files.map(async (file, index) => {
        const buffer = await fs.readFile(file.path);
        await persistInvoiceFile(invoice.id, file, buffer, { pageNumber: index + 1, userId: user?.id });
      })
    );
  }

  await query(`UPDATE invoices SET processing_status = 'processing', processing_error = NULL WHERE id = $1`, [invoice.id]);
  const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [invoice.id])).rows;

  kickInvoiceJob(
    {
      invoice_id: invoice.id,
      mode: "reprocess",
      user_id: user?.id || null,
    },
    () =>
      processMultiPageInvoice({
        org,
        store,
        user,
        files,
        extractPageFn: (file) => extractReprocessPage(file, partyFrom(org, store, user)),
        invoiceId: invoice.id,
        skipPersistFiles: true,
      }).then(async (result) => {
        await writeAudit({
          orgId: org.id,
          userId: user?.id,
          action: "invoice_reread",
          resourceId: invoice.id,
          metadata: { store_id: store.id, files: files.length },
        });
        return result;
      })
  );

  return {
    invoice: publicInvoice({ ...invoice, processing_status: "processing" }, items),
    items: items.map(publicItem),
    status: "processing",
    invoice_id: invoice.id,
    pages_queued: files.length,
  };
}

export async function reprocessInvoice(opts) {
  const started = await startReprocessInvoice(opts);
  const task = runningJobs.get(Number(started.invoice_id));
  if (task) await task;
  const invoice = (await query("SELECT * FROM invoices WHERE id = $1", [started.invoice_id])).rows[0];
  const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [started.invoice_id])).rows;
  return { invoice: publicInvoice(invoice, items), items: items.map(publicItem) };
}

export async function resumeInvoiceProcessing(job) {
  const invoiceId = job?.invoice_id;
  if (!invoiceId) return null;
  const existing = runningJobs.get(Number(invoiceId));
  if (existing) return existing;
  const invoice = (await query("SELECT * FROM invoices WHERE id = $1", [invoiceId])).rows[0];
  if (!invoice || invoice.processing_status === "ready") return null;
  const store = (await query("SELECT * FROM stores WHERE id = $1", [invoice.store_id])).rows[0];
  if (!store) return null;
  const org = (await query("SELECT * FROM organizations WHERE id = $1", [store.organization_id])).rows[0];
  const user = { id: job.user_id || null };
  return runExclusive(invoiceId, async () => {
    const latest = (await query("SELECT processing_status FROM invoices WHERE id = $1", [invoiceId])).rows[0];
    if (!latest || latest.processing_status === "ready") return;
    if (job.mode === "append") {
      await processAppendPages({
        org,
        store,
        user,
        invoiceId,
        fromPage: job.from_page || 1,
      });
      return;
    }
    const files = await filesFromDatabase(invoiceId);
    if (!files.length) throw new Error("No invoice pages stored.");
    await processMultiPageInvoice({
      org,
      store,
      user,
      files,
      metadata: job.metadata || {},
      invoiceId,
      skipPersistFiles: true,
    });
  }).catch(async (err) => {
    console.error("Resumed invoice extract failed:", err);
    await markInvoiceFailed(invoiceId, err);
  });
}

export async function recoverStuckInvoiceProcessing() {
  const { rows } = await query(
    `SELECT id FROM invoices WHERE processing_status = 'processing' ORDER BY id`
  );
  const resumed = [];
  for (const row of rows) {
    if (runningJobs.has(Number(row.id))) continue;
    resumed.push(row.id);
    void resumeInvoiceProcessing({ invoice_id: row.id }).catch((err) => {
      console.error(`Recover invoice ${row.id}:`, err.message);
    });
  }
  if (resumed.length) console.log(`Resuming stuck invoices: ${resumed.join(",")}`);
  return resumed;
}

export async function rematchInvoiceUpcs(invoiceId, { liveRemote = false } = {}) {
  const invoice = (await query("SELECT * FROM invoices WHERE id = $1", [invoiceId])).rows[0];
  if (!invoice) return null;
  const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [invoiceId])).rows;
  if (!items.length) return { invoice: publicInvoice(invoice, items), items: items.map(publicItem), newly_matched: 0 };
  const { invalidateProductCache } = await import("./upcMatcher.js");
  invalidateProductCache();
  const store = (await query("SELECT * FROM stores WHERE id = $1", [invoice.store_id])).rows[0];
  const org = store
    ? (await query("SELECT * FROM organizations WHERE id = $1", [store.organization_id])).rows[0]
    : null;
  const { matchOpts, scope } = await matchingOptions(org, {}, invoice, invoice.supplier_name);
  const matched = await matchInvoiceItems(
    items.map((item) => ({ item_name: item.item_name, size: item.product_size })),
    { ...matchOpts, liveRemote }
  );
  await persistMatchingScope(invoice.id, scope);
  let newlyMatched = 0;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const hit = matched[i]?.match || {};
    const had = Boolean(item.matched_upc && String(item.matched_upc).trim());
    const upc = hit.upc || null;
    if (upc && !had) newlyMatched += 1;
    if (!upc && had) continue;
    await query(
      `UPDATE invoice_items
       SET matched_upc = $1,
           match_score = $2,
           match_method = $3,
           match_note = $4,
           brand = COALESCE($5, brand),
           category = COALESCE($6, category),
           match_candidates = $7::jsonb
       WHERE id = $8`,
      [
        upc,
        hit.confidence || 0,
        hit.match_method || "none",
        hit.match_note || null,
        hit.brand || null,
        hit.category || null,
        JSON.stringify(hit.candidates || []),
        item.id,
      ]
    );
  }
  const updated = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [invoiceId])).rows;
  return {
    invoice: publicInvoice(invoice, updated),
    items: updated.map(publicItem),
    newly_matched: newlyMatched,
    matched: updated.filter((row) => row.matched_upc).length,
    total: updated.length,
  };
}

function normalizeNameSafe(name) {
  return String(name || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export async function rematchMexicoCentralInvoices() {
  const invoices = (
    await query(
      `SELECT id, invoice_number, supplier_name
       FROM invoices
       WHERE invoice_number IN ('2000001', '2000002', '2000005')
          OR lower(COALESCE(supplier_name, supplier, '')) LIKE '%mexico central%'`
    )
  ).rows;
  const before = (
    await query(
      `SELECT COUNT(*) FILTER (WHERE matched_upc IS NOT NULL AND btrim(matched_upc) <> '')::int AS matched,
              COUNT(*)::int AS total
       FROM invoice_items
       WHERE invoice_id = ANY($1::int[])`,
      [invoices.map((row) => row.id)]
    )
  ).rows[0] || { matched: 0, total: 0 };
  const results = [];
  for (const invoice of invoices) {
    results.push(await rematchInvoiceUpcs(invoice.id, { liveRemote: false }));
  }
  const after = (
    await query(
      `SELECT COUNT(*) FILTER (WHERE matched_upc IS NOT NULL AND btrim(matched_upc) <> '')::int AS matched,
              COUNT(*)::int AS total
       FROM invoice_items
       WHERE invoice_id = ANY($1::int[])`,
      [invoices.map((row) => row.id)]
    )
  ).rows[0] || { matched: 0, total: 0 };
  const report = {
    invoices: invoices.map((row) => row.invoice_number),
    before,
    after,
    match_rate_before: before.total ? Number(((before.matched / before.total) * 100).toFixed(1)) : 0,
    match_rate_after: after.total ? Number(((after.matched / after.total) * 100).toFixed(1)) : 0,
    results: results.map((row) => ({
      invoice_id: row.invoice?.id,
      matched: row.matched,
      total: row.total,
      newly_matched: row.newly_matched,
    })),
  };
  await query(
    `INSERT INTO catalog_jobs (name, last_run_at, result)
     VALUES ('mexico_central_rematch', NOW(), $1::jsonb)
     ON CONFLICT (name) DO UPDATE SET last_run_at = NOW(), result = EXCLUDED.result`,
    [JSON.stringify(report)]
  ).catch(() => {});
  return report;
}

export async function invoiceCsv(invoiceId) {
  const invoice = (await query("SELECT * FROM invoices WHERE id = $1", [invoiceId])).rows[0];
  const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [invoiceId])).rows;
  return { invoice, csv: buildInvoiceCsv(invoice, items) };
}

export function parseInvoiceIds(raw) {
  const list = Array.isArray(raw) ? raw : raw == null || raw === "" ? [] : [raw];
  const ids = [...new Set(list.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
  return ids;
}

export async function deleteInvoicesForOrg({ orgId, invoiceIds, storeIds = null }) {
  const ids = parseInvoiceIds(invoiceIds);
  if (!ids.length) throw new AppError("Select at least one invoice to delete.", 400);
  if (ids.length > 200) throw new AppError("Delete up to 200 invoices at a time.", 400);
  if (Array.isArray(storeIds) && storeIds.length === 0) {
    throw new AppError("None of those invoices were found.", 404);
  }

  const { rows } = await query(
    `DELETE FROM invoices
     WHERE id = ANY($1::int[])
       AND store_id IN (SELECT id FROM stores WHERE organization_id = $2::int)
       AND ($3::int[] IS NULL OR store_id = ANY($3::int[]))
     RETURNING id, store_id`,
    [ids, orgId, storeIds]
  );
  if (!rows.length) throw new AppError("None of those invoices were found.", 404);
  return {
    deleted: rows.length,
    ids: rows.map((row) => row.id),
    invoices: rows,
  };
}
