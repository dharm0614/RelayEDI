import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import express from "express";
import multer from "multer";
import { query } from "../lib/db.js";
import { requireAuth, loadOrg, requireActiveStore } from "../middleware/auth.js";
import { requirePermission } from "../middleware/permissions.js";
import { audit } from "../middleware/audit.js";
import { AppError } from "../utils/errors.js";
import { startMultiPageInvoice, startAppendInvoicePages, startReprocessInvoice, invoiceCsv, fileFromBase64, deleteInvoicesForOrg } from "../services/invoiceService.js";
import { generateEDI810 } from "../services/edi810.js";
import { generateAbcExport } from "../services/abcExport.js";
import { publicInvoice, publicInvoiceSummary, publicItem } from "../services/invoicePresenter.js";
import { applyPricingCorrection } from "../services/bulkPricingService.js";
import { extractSize, lookupCatalogSize, normalizeSizeValue } from "../services/sizeExtractorService.js";
import { sendInvoiceEdiNow } from "../services/jobQueue.js";
import { enqueueJob } from "../services/cacheService.js";
import { syncInvoiceToPos } from "../services/posIntegrationService.js";
import { enqueueWebhook } from "../services/webhookService.js";
import { accessibleStoreIds, userCanAccessStore } from "../services/accessControl.js";
import { trackEvent } from "../services/auditAnalytics.js";
import { writeAudit } from "../middleware/audit.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadsDir = path.join(__dirname, "../uploads");
fs.mkdirSync(uploadsDir, { recursive: true });
const ALLOWED_UPLOADS = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/tiff",
  "image/tif",
  "application/pdf",
]);

const upload = multer({
  dest: uploadsDir,
  limits: { fileSize: 25 * 1024 * 1024, files: 20, fieldSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const type = String(file.mimetype || "").toLowerCase();
    const name = String(file.originalname || "").toLowerCase();
    if (ALLOWED_UPLOADS.has(type) || /\.(png|jpe?g|pdf|tiff?|heic|heif)$/.test(name)) {
      cb(null, true);
      return;
    }
    cb(new Error("Upload PNG, JPG, PDF, or TIFF invoices."));
  },
});

function multerError(err) {
  if (!err) return null;
  if (/Unexpected end of form/i.test(err.message || "")) {
    return new AppError("The photo did not finish uploading. Try one file at a time.", 400);
  }
  return new AppError(err.message || "Upload failed.", 400);
}

function receiveInvoice(req, res, next) {
  upload.single("invoice")(req, res, (err) => next(multerError(err) || undefined));
}

function receiveInvoiceBatch(req, res, next) {
  upload.array("invoices", 20)(req, res, (err) => next(multerError(err) || undefined));
}

function receiveInvoicePages(req, res, next) {
  upload.any()(req, res, (err) => next(multerError(err) || undefined));
}

function uploadedFiles(req) {
  if (Array.isArray(req.files) && req.files.length) return req.files;
  if (req.files && typeof req.files === "object") return Object.values(req.files).flat();
  return req.file ? [req.file] : [];
}

export const invoiceRouter = express.Router();
invoiceRouter.use(requireAuth);

async function assertStoreAccess(req, store) {
  const result = await userCanAccessStore({
    userId: req.user?.id,
    storeId: store.id,
    membership: req.membership,
    authType: req.authType,
    apiOrgId: req.apiKey?.organization_id || req.org?.id,
  });
  if (!result.ok) throw new AppError("You do not have access to this store.", 403);
  if (result.storeMember) req.storeMember = result.storeMember;
}

async function loadStore(req) {
  const store = (
    await query("SELECT * FROM stores WHERE id = $1 AND organization_id = $2", [
      req.params.storeId,
      req.org.id,
    ])
  ).rows[0];
  if (!store) throw new AppError("Store not found.", 404);
  await assertStoreAccess(req, store);
  req.store = store;
}

async function attachStore(req, _res, next) {
  try {
    await loadStore(req);
    next();
  } catch (err) {
    next(err);
  }
}

async function collectInvoiceFiles(req) {
  const files = uploadedFiles(req);
  const payloadFiles = Array.isArray(req.body?.files) ? req.body.files : [];
  const fromPayload = await Promise.all(
    payloadFiles.map(async (file) => {
      const image = file?.base64 || file?.image || file?.image_base64;
      if (!image) return null;
      return fileFromBase64(
        image,
        file.media_type || file.mime_type || "image/jpeg",
        file.filename || file.name || "invoice.jpg"
      );
    })
  );
  for (const file of fromPayload) {
    if (file) files.push(file);
  }
  if (!files.length) {
    const image = req.body?.image || req.body?.base64 || req.body?.image_base64;
    if (image) {
      files.push(await fileFromBase64(image, req.body.media_type || req.body.mime_type || "image/jpeg", req.body.filename));
    }
  }
  return files;
}

invoiceRouter.post(
  "/orgs/:orgId/stores/:storeId/invoices",
  loadOrg,
  attachStore,
  requireActiveStore,
  requirePermission("invoices.write"),
  receiveInvoicePages,
  async (req, res, next) => {
    try {
      const files = await collectInvoiceFiles(req);
      if (!files.length) throw new AppError("No invoice image uploaded. Send a file or base64 image.");
      const metadata = parseInvoiceMetadata(req.body || {});
      const result = await startMultiPageInvoice({
        org: req.org,
        store: req.store,
        user: req.user,
        files,
        metadata,
      });
      res.status(202).json({
        status: "processing",
        invoice_id: result.invoice_id,
        pages_queued: result.pages_queued,
        ...result.invoice,
        invoice: result.invoice,
        items: result.items,
      });
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.post(
  "/orgs/:orgId/stores/:storeId/invoices/batch",
  loadOrg,
  attachStore,
  requireActiveStore,
  requirePermission("invoices.write"),
  receiveInvoicePages,
  async (req, res, next) => {
    try {
      const files = await collectInvoiceFiles(req);
      if (!files.length) throw new AppError("No invoice files uploaded.");
      const result = await startMultiPageInvoice({
        org: req.org,
        store: req.store,
        user: req.user,
        files,
        metadata: parseInvoiceMetadata(req.body || {}),
      });
      res.status(202).json({
        status: "processing",
        invoice_id: result.invoice_id,
        pages_queued: result.pages_queued,
        invoice: result.invoice,
        invoices: [result.invoice],
        items: result.items,
        errors: [],
      });
    } catch (err) {
      next(err);
    }
  }
);

function parseInvoiceMetadata(body = {}) {
  let meta = body.invoice_metadata;
  if (typeof meta === "string") {
    try {
      meta = JSON.parse(meta);
    } catch {
      meta = {};
    }
  }
  meta = meta && typeof meta === "object" && !Array.isArray(meta) ? meta : {};
  return {
    supplier_name: meta.supplier_name || body.supplier_name || null,
    invoice_number: meta.invoice_number || body.invoice_number || null,
    invoice_date: meta.invoice_date || body.invoice_date || null,
    category: meta.category || meta.product_category || body.category || body.product_category || null,
    region: meta.region || meta.matching_region || body.region || body.matching_region || null,
  };
}

invoiceRouter.post(
  "/orgs/:orgId/stores/:storeId/invoices/multi-upload",
  loadOrg,
  attachStore,
  requireActiveStore,
  requirePermission("invoices.write"),
  receiveInvoicePages,
  async (req, res, next) => {
    try {
      const files = await collectInvoiceFiles(req);
      if (!files.length) throw new AppError("Add at least one photo or PDF. Multiple files become one invoice.");
      const result = await startMultiPageInvoice({
        org: req.org,
        store: req.store,
        user: req.user,
        files,
        metadata: parseInvoiceMetadata(req.body || {}),
      });
      res.status(202).json({
        status: "processing",
        invoice_id: result.invoice_id,
        pages_queued: result.pages_queued,
        ...result.invoice,
        invoice: result.invoice,
        items: result.items,
      });
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.post(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/pages",
  loadOrg,
  attachStore,
  requireActiveStore,
  requirePermission("invoices.write"),
  receiveInvoicePages,
  async (req, res, next) => {
    try {
      const files = await collectInvoiceFiles(req);
      if (!files.length) throw new AppError("Add at least one photo or PDF to this invoice.");
      const result = await startAppendInvoicePages({
        org: req.org,
        store: req.store,
        user: req.user,
        invoiceId: req.params.invoiceId,
        files,
      });
      res.status(202).json({
        status: "processing",
        added: result.added,
        pages_queued: result.pages_queued,
        invoice_id: result.invoice_id,
        invoice: result.invoice,
        items: result.items,
      });
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.post(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/reprocess",
  loadOrg,
  attachStore,
  requireActiveStore,
  requirePermission("invoices.write"),
  receiveInvoicePages,
  async (req, res, next) => {
    try {
      const files = await collectInvoiceFiles(req);
      const result = await startReprocessInvoice({
        org: req.org,
        store: req.store,
        user: req.user,
        invoiceId: req.params.invoiceId,
        files,
      });
      res.status(202).json({ status: "processing", invoice: result.invoice, items: result.items, pages_queued: result.pages_queued });
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.post(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/rematch",
  loadOrg,
  attachStore,
  requireActiveStore,
  requirePermission("invoices.write"),
  async (req, res, next) => {
    try {
      const { rematchInvoiceUpcs } = await import("../services/invoiceService.js");
      const result = await rematchInvoiceUpcs(req.params.invoiceId, { liveRemote: false });
      if (!result) throw new AppError("Invoice not found.", 404);
      res.json({
        status: "ok",
        invoice: result.invoice,
        items: result.items,
        newly_matched: result.newly_matched,
        matched: result.matched,
        total: result.total,
      });
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.get("/orgs/:orgId/stores/:storeId/invoices", loadOrg, requirePermission("invoices.read"), async (req, res, next) => {
  try {
    await loadStore(req);
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const offset = Number(req.query.offset) || 0;
    const { rows } = await query(
      `SELECT i.*,
              (SELECT COUNT(*) FROM invoice_items ii WHERE ii.invoice_id = i.id)::int AS item_count
       FROM invoices i WHERE i.store_id = $1 ORDER BY i.created_at DESC LIMIT $2 OFFSET $3`,
      [req.store.id, limit, offset]
    );
    res.json({ status: "ok", invoices: rows.map(publicInvoiceSummary) });
  } catch (err) {
    next(err);
  }
});

invoiceRouter.get("/orgs/:orgId/invoices", loadOrg, requirePermission("invoices.read"), async (req, res, next) => {
  try {
    const storeIds = await accessibleStoreIds(req.user?.id, req.org.id, req.membership?.role);
    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const { rows } = await query(
      `SELECT i.*, s.name AS store_name,
              (SELECT COUNT(*) FROM invoice_items ii WHERE ii.invoice_id = i.id)::int AS item_count
       FROM invoices i
       JOIN stores s ON s.id = i.store_id
       WHERE s.organization_id = $1
         AND ($2::int[] IS NULL OR i.store_id = ANY($2::int[]))
       ORDER BY i.created_at DESC
       LIMIT $3`,
      [req.org.id, storeIds, limit]
    );
    res.json({ status: "ok", invoices: rows.map(publicInvoiceSummary) });
  } catch (err) {
    next(err);
  }
});

invoiceRouter.post(
  "/orgs/:orgId/invoices/bulk-delete",
  loadOrg,
  requirePermission("invoices.write"),
  async (req, res, next) => {
    try {
      const storeIds = await accessibleStoreIds(req.user?.id, req.org.id, req.membership?.role);
      const result = await deleteInvoicesForOrg({
        orgId: req.org.id,
        invoiceIds: req.body?.invoice_ids || req.body?.ids,
        storeIds,
      });
      await writeAudit({
        orgId: req.org.id,
        userId: req.user.id,
        action: "invoices_deleted",
        resourceId: result.ids[0],
        metadata: { invoice_ids: result.ids, deleted: result.deleted },
      });
      res.json({ status: "ok", deleted: result.deleted, invoice_ids: result.ids });
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.get(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId",
  loadOrg,
  requirePermission("invoices.read"),
  async (req, res, next) => {
    try {
      await loadStore(req);
      const invoice = (
        await query("SELECT * FROM invoices WHERE id = $1 AND store_id = $2", [req.params.invoiceId, req.store.id])
      ).rows[0];
      if (!invoice) throw new AppError("Invoice not found.", 404);
      const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [invoice.id])).rows;
      res.json({
        status: "ok",
        invoice: publicInvoice(invoice, items),
      });
    } catch (err) {
      next(err);
    }
  }
);

async function resolveCorrectedSize(current, body, itemName, upc) {
  const sentSize = body.product_size != null ? body.product_size : body.size;
  if (sentSize != null) {
    const trimmed = String(sentSize).trim();
    if (!trimmed) return extractSize(itemName);
    return normalizeSizeValue(trimmed) || extractSize(`${itemName} ${trimmed}`) || trimmed;
  }
  const fromName = extractSize(itemName);
  if (fromName && fromName !== current.product_size) return fromName;
  if (upc && upc !== current.matched_upc) {
    const fromCatalog = await lookupCatalogSize(upc, itemName).catch(() => null);
    if (fromCatalog) return fromCatalog;
  }
  return fromName || current.product_size || null;
}

async function correctInvoiceItem(req, res) {
  await loadStore(req);
  const current = (
    await query("SELECT * FROM invoice_items WHERE id = $1 AND invoice_id = $2", [req.params.itemId, req.params.invoiceId])
  ).rows[0];
  if (!current) throw new AppError("Item not found.", 404);

  const upc = req.body.upc != null || req.body.matched_upc != null
    ? String(req.body.upc || req.body.matched_upc || "").trim()
    : current.matched_upc;
  const itemName = req.body.item_name != null || req.body.product_name != null
    ? String(req.body.item_name || req.body.product_name || "").trim() || current.item_name
    : current.item_name;
  const productSize = await resolveCorrectedSize(current, req.body || {}, itemName, upc);
  const unitOfMeasure = req.body.unit_of_measure != null ? String(req.body.unit_of_measure).trim() : current.unit_of_measure;
  const unitPrice = req.body.unit_price != null ? Number(req.body.unit_price) : Number(current.unit_price);
  const quantity = req.body.quantity != null ? Number(req.body.quantity) : Number(current.quantity);
  const extended = Number.isFinite(unitPrice) && Number.isFinite(quantity) ? unitPrice * quantity : current.extended_price;

  const { rows } = await query(
    `UPDATE invoice_items
     SET item_name = $10::text,
         product_size = $11::varchar,
         matched_upc = $1::varchar,
         unit_of_measure = $2::varchar,
         unit_price = $3::numeric,
         quantity = $4::numeric,
         extended_price = $5::numeric,
         total_price = $5::numeric,
         corrected_by_user = $6::int,
         match_method = CASE WHEN $1::varchar IS DISTINCT FROM $8::varchar THEN 'user_correction' ELSE match_method END
     WHERE id = $7::int AND invoice_id = $9::int RETURNING *`,
    [upc, unitOfMeasure, unitPrice, quantity, extended, req.user.id, req.params.itemId, current.matched_upc, req.params.invoiceId, itemName, productSize]
  );
  if (upc && upc !== current.matched_upc) {
    const { applyUserCorrection } = await import("../services/userCorrectionService.js");
    const { invalidateProductCache } = await import("../services/upcMatcher.js");
    await applyUserCorrection({
      userId: req.user.id,
      storeId: req.store.id,
      itemName: rows[0].item_name,
      upc,
      supplier: req.store.name,
      sku: rows[0].sku,
    });
    invalidateProductCache();
  }
  const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [req.params.invoiceId])).rows;
  res.json({ status: "ok", items: items.map(publicItem), item: publicItem(rows[0]) });
}

async function correctInvoicePricing(req, res) {
  await loadStore(req);
  const current = (
    await query("SELECT * FROM invoice_items WHERE id = $1 AND invoice_id = $2", [req.params.itemId, req.params.invoiceId])
  ).rows[0];
  if (!current) throw new AppError("Item not found.", 404);
  const updated = await applyPricingCorrection({
    item: current,
    body: req.body || {},
    userId: req.user.id,
    storeId: req.store.id,
  });
  const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [req.params.invoiceId])).rows;
  res.json({ status: "ok", items: items.map(publicItem), item: publicItem(updated) });
}

invoiceRouter.patch(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId",
  loadOrg,
  attachStore,
  requireActiveStore,
  requirePermission("invoices.write"),
  audit("invoice_updated"),
  async (req, res, next) => {
    try {
      const supplierName = req.body.supplier_name != null ? String(req.body.supplier_name).trim() : null;
      const { rows } = await query(
        `UPDATE invoices SET
           supplier_name = COALESCE($1, supplier_name),
           supplier = COALESCE($1, supplier),
           supplier_address = COALESCE($2, supplier_address),
           supplier_phone = COALESCE($3, supplier_phone),
           invoice_number = COALESCE($4, invoice_number),
           invoice_date = COALESCE($5, invoice_date),
           po_number = COALESCE($6, po_number),
           payment_terms = COALESCE($7, payment_terms),
           notes = COALESCE($8, notes)
         WHERE id = $9 AND store_id = $10
         RETURNING *`,
        [
          supplierName,
          req.body.supplier_address ?? null,
          req.body.supplier_phone ?? null,
          req.body.invoice_number ?? null,
          req.body.invoice_date ?? null,
          req.body.po_number ?? null,
          req.body.payment_terms ?? null,
          req.body.notes ?? null,
          req.params.invoiceId,
          req.store.id,
        ]
      );
      if (!rows[0]) throw new AppError("Invoice not found.", 404);
      const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [rows[0].id])).rows;
      res.json({ status: "ok", invoice: publicInvoice(rows[0], items) });
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.patch(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/items/:itemId",
  loadOrg,
  attachStore,
  requireActiveStore,
  requirePermission("invoices.write"),
  audit("upc_corrected"),
  async (req, res, next) => {
    try {
      const pricing =
        req.body?.units_per_case != null ||
        req.body?.case_cost != null ||
        req.body?.per_unit_price != null ||
        req.body?.case_quantity != null;
      if (pricing) await correctInvoicePricing(req, res);
      else await correctInvoiceItem(req, res);
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.post(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/items/:itemId/correct-pricing",
  loadOrg,
  attachStore,
  requireActiveStore,
  requirePermission("invoices.write"),
  audit("pricing_corrected"),
  async (req, res, next) => {
    try {
      await correctInvoicePricing(req, res);
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.post(
  "/invoices/:invoiceId/items/:itemId/correct-pricing",
  requirePermission("invoices.write"),
  audit("pricing_corrected"),
  async (req, res, next) => {
    try {
      const invoice = (await query("SELECT * FROM invoices WHERE id = $1", [req.params.invoiceId])).rows[0];
      if (!invoice) throw new AppError("Invoice not found.", 404);
      req.params.storeId = String(invoice.store_id);
      await loadStore(req);
      await correctInvoicePricing(req, res);
    } catch (err) {
      next(err);
    }
  }
);

async function sendInvoiceCsv(req, res) {
  await loadStore(req);
  const { invoice, csv } = await invoiceCsv(req.params.invoiceId);
  await query("UPDATE invoices SET csv_exported = TRUE WHERE id = $1", [invoice.id]);
  await trackEvent("csv_exported", {
    organizationId: req.org.id,
    storeId: req.store.id,
    userId: req.user.id,
    metadata: { invoice_id: invoice.id, channel: "download" },
  });
  await writeAudit({
    orgId: req.org.id,
    userId: req.user.id,
    action: "export_downloaded",
    resourceId: invoice.id,
  });
  await enqueueWebhook(req.org.id, "csv_exported", { invoice_id: invoice.id });
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="invoice-${invoice.id}.csv"`);
  res.send(csv);
}

async function sendInvoiceEdi(req, res) {
  await loadStore(req);
  const { invoice, edi, filename } = await generateEDI810(req.params.invoiceId, { storeId: req.store.id });
  await trackEvent("edi_exported", {
    organizationId: req.org.id,
    storeId: req.store.id,
    userId: req.user.id,
    metadata: { invoice_id: invoice.id, channel: "download" },
  });
  await writeAudit({
    orgId: req.org.id,
    userId: req.user.id,
    action: "edi_exported",
    resourceId: invoice.id,
  });
  await enqueueWebhook(req.org.id, "edi_exported", { invoice_id: invoice.id });
  res.setHeader("Content-Type", "application/edi-x12; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(edi);
}

invoiceRouter.get(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/export/csv",
  loadOrg,
  requirePermission("invoices.read"),
  async (req, res, next) => {
    try {
      await sendInvoiceCsv(req, res);
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.post(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/csv",
  loadOrg,
  requirePermission("invoices.read"),
  async (req, res, next) => {
    try {
      await sendInvoiceCsv(req, res);
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.get(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/export/edi",
  loadOrg,
  requirePermission("invoices.read"),
  async (req, res, next) => {
    try {
      await sendInvoiceEdi(req, res);
    } catch (err) {
      next(err);
    }
  }
);

async function sendInvoiceAbc(req, res) {
  await loadStore(req);
  const { invoice, abc, filename } = await generateAbcExport(req.params.invoiceId, {
    storeId: req.store.id,
    vendorTag: req.query.vendor,
    storeRef: req.query.store_ref,
  });
  await trackEvent("abc_exported", {
    organizationId: req.org.id,
    storeId: req.store.id,
    userId: req.user.id,
    metadata: { invoice_id: invoice.id, channel: "download" },
  });
  await writeAudit({ orgId: req.org.id, userId: req.user.id, action: "abc_exported", resourceId: invoice.id });
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(abc);
}

invoiceRouter.get(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/export/abc",
  loadOrg,
  requirePermission("invoices.read"),
  async (req, res, next) => {
    try {
      await sendInvoiceAbc(req, res);
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.get("/invoices/:invoiceId/export/edi", async (req, res, next) => {
  try {
    const invoice = (await query("SELECT * FROM invoices WHERE id = $1", [req.params.invoiceId])).rows[0];
    if (!invoice) throw new AppError("Invoice not found.", 404);
    const store = (await query("SELECT * FROM stores WHERE id = $1", [invoice.store_id])).rows[0];
    if (!store) throw new AppError("Store not found.", 404);
    req.params.storeId = String(store.id);
    req.params.orgId = String(store.organization_id);
    await new Promise((resolve, reject) => loadOrg(req, res, (err) => (err ? reject(err) : resolve())));
    await sendInvoiceEdi(req, res);
  } catch (err) {
    next(err);
  }
});

invoiceRouter.post(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/items/:itemId/correct",
  loadOrg,
  attachStore,
  requireActiveStore,
  requirePermission("invoices.write"),
  audit("upc_corrected"),
  async (req, res, next) => {
    try {
      await correctInvoiceItem(req, res);
    } catch (err) {
      next(err);
    }
  }
);

async function loadInvoiceForOrg(req) {
  const invoice = (
    await query(
      `SELECT i.*
       FROM invoices i
       JOIN stores s ON s.id = i.store_id
       WHERE i.id = $1 AND s.organization_id = $2`,
      [req.params.invoiceId, req.org.id]
    )
  ).rows[0];
  if (!invoice) throw new AppError("Invoice not found.", 404);
  const store = (await query(`SELECT * FROM stores WHERE id = $1`, [invoice.store_id])).rows[0];
  if (!store) throw new AppError("Store not found.", 404);
  await assertStoreAccess(req, store);
  req.store = store;
  return invoice;
}

async function barcodeCorrectionHandler(req, res) {
  const invoice = await loadInvoiceForOrg(req);
  const item = (
    await query(`SELECT * FROM invoice_items WHERE id = $1 AND invoice_id = $2`, [
      req.params.itemId,
      invoice.id,
    ])
  ).rows[0];
  if (!item) throw new AppError("Item not found.", 404);
  const upc = String(req.body?.upc || req.body?.barcode || req.body?.matched_upc || "").trim();
  const { applyBarcodeCorrection } = await import("../services/userCorrectionService.js");
  const { invalidateProductCache } = await import("../services/upcMatcher.js");
  const result = await applyBarcodeCorrection({
    userId: req.user?.id,
    storeId: req.store.id,
    orgId: req.org.id,
    invoiceId: invoice.id,
    item,
    upc,
    supplier: req.store.name,
  });
  const { rowCount } = await query(
    `UPDATE invoice_items
     SET matched_upc = $1,
         match_method = 'barcode_correction',
         match_note = $2,
         gap_status = 'resolved',
         gap_candidates = '[]'::jsonb,
         corrected_by_user = $3
     WHERE id = $4 AND invoice_id = $5`,
    [
      result.product?.upc || String(upc).replace(/\D/g, ""),
      result.promoted
        ? "Added to the shared catalog after 3 stores scanned this barcode."
        : "Saved from a barcode scan. The alias is live for every store on this distributor. After 3 stores confirm, the catalog row is marked user_verified.",
      req.user?.id || null,
      item.id,
      invoice.id,
    ]
  );
  if (!rowCount) throw new AppError("Item not found.", 404);
  invalidateProductCache();
  const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [invoice.id])).rows;
  const updated = items.find((row) => String(row.id) === String(item.id));
  res.json({
    status: "ok",
    item: publicItem(updated),
    items: items.map(publicItem),
    stores: result.stores,
    promoted: result.promoted,
    rematched: result.rematched,
    confirmations_needed: Math.max(0, 3 - Number(result.stores || 0)),
  });
}

invoiceRouter.post(
  "/orgs/:orgId/invoices/:invoiceId/items/:itemId/barcode-correction",
  loadOrg,
  requirePermission("invoices.write"),
  audit("upc_corrected"),
  async (req, res, next) => {
    try {
      await barcodeCorrectionHandler(req, res);
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.post(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/items/:itemId/barcode-correction",
  loadOrg,
  attachStore,
  requirePermission("invoices.write"),
  audit("upc_corrected"),
  async (req, res, next) => {
    try {
      await barcodeCorrectionHandler(req, res);
    } catch (err) {
      next(err);
    }
  }
);

async function fillGapsHandler(req, res) {
  const invoice = await loadInvoiceForOrg(req);
  const wait = req.body?.wait === true || req.query?.wait === "1";
  if (!wait) {
    enqueueJob({ type: "gap_fill", invoice_id: invoice.id }).catch(() => {});
    const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [invoice.id])).rows;
    res.json({ status: "ok", queued: true, invoice: publicInvoice(invoice, items) });
    return;
  }
  const { fillGapsForInvoice } = await import("../services/gapFillerService.js");
  const report = await fillGapsForInvoice(invoice.id, { forceVision: wait });
  const updated = (await query("SELECT * FROM invoices WHERE id = $1", [invoice.id])).rows[0];
  const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id", [invoice.id])).rows;
  res.json({
    status: "ok",
    report,
    invoice: publicInvoice(updated, items),
  });
}

invoiceRouter.post(
  "/orgs/:orgId/invoices/:invoiceId/fill-gaps",
  loadOrg,
  requirePermission("invoices.write"),
  async (req, res, next) => {
    try {
      await fillGapsHandler(req, res);
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.post(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/fill-gaps",
  loadOrg,
  attachStore,
  requirePermission("invoices.write"),
  async (req, res, next) => {
    try {
      await fillGapsHandler(req, res);
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.delete(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId",
  loadOrg,
  attachStore,
  requirePermission("invoices.write"),
  audit("invoice_deleted"),
  async (req, res, next) => {
    try {
      const { rowCount } = await query("DELETE FROM invoices WHERE id = $1 AND store_id = $2", [
        req.params.invoiceId,
        req.store.id,
      ]);
      if (!rowCount) throw new AppError("Invoice not found.", 404);
      res.json({ status: "ok" });
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.post(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/email-csv",
  loadOrg,
  requirePermission("invoices.write"),
  async (req, res, next) => {
    try {
      await loadStore(req);
      const toEmail = String(req.body.email || "").trim();
      const result = await sendInvoiceEdiNow({
        invoiceId: req.params.invoiceId,
        toEmail,
        storeName: req.store.name,
        userId: req.user.id,
        fromUserEmail: req.user.email,
        fromUserName: req.user.name || req.user.store_name,
      });
      res.json({ status: "ok", emailed: true, email: result.to, message: `EDI emailed to ${result.to}` });
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.post(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/email-edi",
  loadOrg,
  requirePermission("invoices.write"),
  async (req, res, next) => {
    try {
      await loadStore(req);
      const toEmail = String(req.body.email || "").trim();
      const result = await sendInvoiceEdiNow({
        invoiceId: req.params.invoiceId,
        toEmail,
        storeName: req.store.name,
        userId: req.user.id,
        fromUserEmail: req.user.email,
        fromUserName: req.user.name || req.user.store_name,
      });
      res.json({ status: "ok", emailed: true, email: result.to, message: `EDI emailed to ${result.to}` });
    } catch (err) {
      next(err);
    }
  }
);

invoiceRouter.post(
  "/orgs/:orgId/stores/:storeId/invoices/:invoiceId/sync-to-pos",
  loadOrg,
  attachStore,
  requireActiveStore,
  requirePermission("invoices.write"),
  audit("pos_sync"),
  async (req, res, next) => {
    try {
      await loadStore(req);
      const invoice = (
        await query("SELECT * FROM invoices WHERE id = $1 AND store_id = $2", [req.params.invoiceId, req.store.id])
      ).rows[0];
      const items = (await query("SELECT * FROM invoice_items WHERE invoice_id = $1", [invoice.id])).rows;
      const sync = await syncInvoiceToPos({ store: req.store, invoice, items });
      res.json({
        status: sync.status === "failed" ? "error" : "ok",
        sync,
        fallback_csv: Boolean(sync.fallback_csv),
        error: sync.error,
      });
    } catch (err) {
      next(err);
    }
  }
);
