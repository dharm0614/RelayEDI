import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import express from "express";
import multer from "multer";
import { query } from "../lib/db.js";
import { requireActiveSubscription, requireAuth, requireVerified } from "../middleware/auth.js";
import { extractInvoiceFromImage } from "../services/claudeVision.js";
import { matchInvoiceItems } from "../services/upcMatcher.js";
import { buildModisoftCsv } from "../services/csvExport.js";
import { trackEvent } from "../services/analyticsService.js";
import { queueEdiEmail } from "../services/jobQueue.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadsDir = path.join(__dirname, "..", "uploads");
fs.mkdirSync(uploadsDir, { recursive: true });

const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadsDir),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "") || ".jpg";
    cb(null, `invoice-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_TYPES.has(file.mimetype)) {
      cb(new Error("Upload a JPEG, PNG, GIF, or WebP invoice photo."));
      return;
    }
    cb(null, true);
  },
});

export const invoiceRouter = express.Router();
invoiceRouter.use(requireAuth, requireVerified, requireActiveSubscription);

function toDateOrNull(value) {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

function mapItemForClient(item, index) {
  const match = item.match || {};
  return {
    id: item.id || index + 1,
    item_name: item.item_name,
    quantity: item.quantity,
    unit_price: item.unit_price,
    total_price: item.total_price,
    supplier: item.supplier,
    pack_size: item.pack_size || match.pack_size || "",
    upc: item.upc || match.upc || "",
    brand: item.brand || match.brand || "",
    category: item.category || match.category || "",
    matched_name: match.matched_name || "",
    match_score: match.match_score ?? null,
    confidence: match.confidence ?? 0,
    match_method: match.match_method || null,
    match,
  };
}

invoiceRouter.post("/upload-invoice", upload.single("invoice"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({
      status: "error",
      error: "No invoice image uploaded. Use form field name \"invoice\".",
    });
  }

  try {
    const buffer = await fs.promises.readFile(req.file.path);
    const base64 = buffer.toString("base64");
    const mediaType = req.file.mimetype || "image/jpeg";

    let extracted;
    try {
      extracted = await extractInvoiceFromImage({
        base64,
        mediaType,
        storeName: req.user?.store_name,
      });
    } catch (err) {
      return res.status(422).json({
        status: "error",
        error: "Invoice extraction failed. Check the photo is a clear supplier invoice and try again.",
      });
    }

    const matchedItems = await matchInvoiceItems(extracted.items);
    const matchedCount = matchedItems.filter((item) => item.match?.upc).length;

    const insert = await query(
      `INSERT INTO user_invoices (user_id, supplier_name, invoice_date, invoice_number, items)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       RETURNING *`,
      [
        req.user.id,
        extracted.supplier_name,
        toDateOrNull(extracted.invoice_date),
        extracted.invoice_number,
        JSON.stringify(matchedItems),
      ]
    );

    await query(
      `UPDATE users SET invoices_this_month = invoices_this_month + 1 WHERE id = $1`,
      [req.user.id]
    );

    const invoice = insert.rows[0];
    await trackEvent("invoice_uploaded", {
      userId: req.user.id,
      storeName: req.user.store_name,
      properties: { invoice_id: invoice.id, item_count: matchedItems.length },
    });
    await trackEvent("upc_matched", {
      userId: req.user.id,
      storeName: req.user.store_name,
      properties: {
        invoice_id: invoice.id,
        matched: matchedCount,
        total: matchedItems.length,
        success_rate: matchedItems.length ? matchedCount / matchedItems.length : 0,
      },
    });

    return res.json({
      status: "ok",
      extraction_source: extracted.source,
      invoice: {
        id: invoice.id,
        user_id: invoice.user_id,
        supplier_name: invoice.supplier_name,
        invoice_date: invoice.invoice_date,
        invoice_number: invoice.invoice_number,
        created_at: invoice.created_at,
        filename: req.file.filename,
        items: matchedItems.map(mapItemForClient),
      },
    });
  } catch (err) {
    console.error("upload-invoice failed:", err);
    return res.status(500).json({ status: "error", error: err.message });
  }
});

invoiceRouter.get("/invoices", async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT id, user_id, supplier_name, invoice_date, invoice_number, created_at,
              jsonb_array_length(items) AS item_count
       FROM user_invoices
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT 25`,
      [req.user.id]
    );
    res.json({ status: "ok", invoices: rows });
  } catch (err) {
    res.status(500).json({ status: "error", error: err.message });
  }
});

invoiceRouter.get("/invoices/:id", async (req, res) => {
  try {
    const { rows } = await query(
      "SELECT * FROM user_invoices WHERE id = $1 AND user_id = $2",
      [req.params.id, req.user.id]
    );
    if (!rows.length) {
      return res.status(404).json({ status: "error", error: "Invoice not found." });
    }
    const invoice = rows[0];
    res.json({
      status: "ok",
      invoice: {
        ...invoice,
        items: (invoice.items || []).map(mapItemForClient),
      },
    });
  } catch (err) {
    res.status(500).json({ status: "error", error: err.message });
  }
});

invoiceRouter.patch("/invoices/:id/items", async (req, res) => {
  const { itemIndex, upc, brand } = req.body || {};
  if (itemIndex == null) {
    return res.status(400).json({ status: "error", error: "itemIndex is required." });
  }

  try {
    const { rows } = await query(
      "SELECT * FROM user_invoices WHERE id = $1 AND user_id = $2",
      [req.params.id, req.user.id]
    );
    if (!rows.length) {
      return res.status(404).json({ status: "error", error: "Invoice not found." });
    }

    const invoice = rows[0];
    const items = invoice.items || [];
    if (!items[itemIndex]) {
      return res.status(400).json({ status: "error", error: "Item index out of range." });
    }

    const item = items[itemIndex];
    if (upc != null) {
      item.upc = String(upc).trim();
      item.match = { ...(item.match || {}), upc: item.upc };
    }
    if (brand != null) {
      item.brand = brand;
      item.match = { ...(item.match || {}), brand };
    }

    await query("UPDATE user_invoices SET items = $1::jsonb WHERE id = $2", [
      JSON.stringify(items),
      invoice.id,
    ]);

    if (upc) {
      await query(
        `INSERT INTO upc_submissions (user_id, item_name, upc, supplier, image_url, verified)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [req.user.id, item.item_name, String(upc).trim(), invoice.supplier_name, null, false]
      );
    }

    res.json({
      status: "ok",
      invoice: {
        ...invoice,
        items: items.map(mapItemForClient),
      },
    });
  } catch (err) {
    res.status(500).json({ status: "error", error: err.message });
  }
});

async function loadOwnedInvoice(req, res) {
  const { rows } = await query("SELECT * FROM user_invoices WHERE id = $1 AND user_id = $2", [
    req.params.invoiceId || req.params.id,
    req.user.id,
  ]);
  if (!rows.length) {
    res.status(404).json({ status: "error", error: "Invoice not found." });
    return null;
  }
  return rows[0];
}

invoiceRouter.post("/download-csv/:invoiceId", async (req, res) => {
  try {
    const invoice = await loadOwnedInvoice(req, res);
    if (!invoice) return;
    const csv = buildModisoftCsv(invoice.items || [], invoice.supplier_name);
    await trackEvent("csv_exported", {
      userId: req.user.id,
      storeName: req.user.store_name,
      properties: { invoice_id: invoice.id, channel: "download" },
    });
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="invoice-${invoice.id}.csv"`);
    res.send(csv);
  } catch (err) {
    res.status(500).json({ status: "error", error: err.message });
  }
});

async function queueInvoiceEdiEmail(req, res) {
  try {
    const invoice = await loadOwnedInvoice(req, res);
    if (!invoice) return;
    const toEmail = String(req.body?.email || req.user.email).trim();
    await queueEdiEmail({ user: req.user, invoiceId: invoice.id, toEmail });
    res.json({
      status: "ok",
      message: `EDI queued for ${toEmail}`,
    });
  } catch (err) {
    res.status(500).json({ status: "error", error: err.message });
  }
}

invoiceRouter.post("/email-edi/:invoiceId", queueInvoiceEdiEmail);
invoiceRouter.post("/email-csv/:invoiceId", queueInvoiceEdiEmail);
