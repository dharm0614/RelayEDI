import express from "express";
import multer from "multer";
import { query } from "../lib/db.js";
import { requireAuth, loadOrg, loadStoreById } from "../middleware/auth.js";
import { requirePermission, requireOrgAdmin } from "../middleware/permissions.js";
import { orgSummary } from "../services/auditAnalytics.js";
import { AppError } from "../utils/errors.js";
import { accessibleStoreIds } from "../services/accessControl.js";

const catalogUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
});

export const upcRouter = express.Router();

upcRouter.get("/upc-database", requireAuth, async (req, res, next) => {
  try {
    const q = `%${String(req.query.q || "").trim()}%`;
    const category = req.query.category;
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const { rows } = await query(
      `SELECT id, upc, item_name, brand, category, pack_size, supplier, source
       FROM upc_database
       WHERE ($1 = '%%' OR item_name ILIKE $1 OR brand ILIKE $1 OR upc ILIKE $1)
         AND ($2::text IS NULL OR category = $2)
       ORDER BY item_name
       LIMIT $3`,
      [q, category || null, limit]
    );
    res.json({ status: "ok", products: rows });
  } catch (err) {
    next(err);
  }
});

upcRouter.get("/upc/go-upc/usage", requireAuth, async (_req, res, next) => {
  try {
    const catalog = await query("SELECT source, COUNT(*)::int AS n FROM upc_database GROUP BY source ORDER BY n DESC");
    const spend = (
      await query(
        `SELECT COUNT(*)::int AS calls,
                COUNT(*) FILTER (WHERE cached)::int AS cached,
                COALESCE(SUM(cost_cents),0)::int AS cost_cents
         FROM go_upc_calls`
      )
    ).rows[0];
    const aliases = (await query("SELECT COUNT(*)::int AS n FROM upc_name_aliases")).rows[0].n;
    const submissions = (
      await query(
        `SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE verified)::int AS verified
         FROM upc_submissions`
      )
    ).rows[0];
    const month = (
      await query(
        `SELECT COUNT(*)::int AS calls,
                COUNT(*) FILTER (WHERE cached)::int AS cached,
                COALESCE(SUM(cost_cents),0)::int AS cost_cents
         FROM go_upc_calls
         WHERE created_at >= date_trunc('month', NOW())`
      )
    ).rows[0];
    const totalCalls = spend.calls || 0;
    const cacheHitRate = totalCalls ? Number((spend.cached / totalCalls).toFixed(2)) : 0;
    const monthCost = Number((month.cost_cents / 100).toFixed(2));
    res.json({
      status: "ok",
      live: isGoUpcConfigured(),
      cost_per_call_usd: 0.02,
      total_calls: totalCalls,
      total_cost: `$${(spend.cost_cents / 100).toFixed(2)}`,
      calls_this_month: month.calls,
      estimated_monthly_at_scale: `$${Math.max(50, Math.round(monthCost * 20)).toFixed(0)}`,
      cached_hits: spend.cached,
      cache_hit_rate: String(cacheHitRate),
      catalog: Object.fromEntries(catalog.rows.map((row) => [row.source, row.n])),
      catalog_total: catalog.rows.reduce((sum, row) => sum + row.n, 0),
      go_upc: {
        ...spend,
        cost_usd: Number((spend.cost_cents / 100).toFixed(2)),
      },
      aliases,
      submissions,
    });
  } catch (err) {
    next(err);
  }
});

upcRouter.post("/upc-submissions", requireAuth, async (req, res, next) => {
  try {
    const { applyUserCorrection } = await import("../services/userCorrectionService.js");
    const { invalidateProductCache } = await import("../services/upcMatcher.js");
    const result = await applyUserCorrection({
      userId: req.user.id,
      storeId: req.body.store_id,
      itemName: req.body.item_name,
      upc: req.body.upc || req.body.submitted_upc,
      supplier: req.body.supplier,
    });
    invalidateProductCache();
    res.status(201).json({ status: "ok", ...result });
  } catch (err) {
    next(err);
  }
});

upcRouter.get("/upc-submissions/:id", requireAuth, async (req, res, next) => {
  try {
    const { rows } = await query("SELECT * FROM upc_submissions WHERE id = $1", [req.params.id]);
    res.json({ status: "ok", submission: rows[0] || null });
  } catch (err) {
    next(err);
  }
});

export const analyticsRouter = express.Router();
analyticsRouter.use(requireAuth);

analyticsRouter.get("/orgs/:orgId/analytics/summary", loadOrg, requirePermission("analytics.read"), async (req, res, next) => {
  try {
    const stores = (await query("SELECT COUNT(*)::int AS c FROM stores WHERE organization_id = $1 AND active", [req.org.id])).rows[0].c;
    const billed = (
      await query(
        `SELECT COUNT(*)::int AS c FROM stores WHERE organization_id = $1 AND subscription_status = 'active'`,
        [req.org.id]
      )
    ).rows[0].c;
    const summary = await orgSummary(req.org.id);
    res.json({
      status: "ok",
      summary: {
        ...summary,
        store_count: stores,
        mrr_cents: billed * 10000,
        subscription_status: req.org.subscription_status,
        tier: req.org.tier,
      },
    });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/orgs/:orgId/analytics/invoices", loadOrg, requirePermission("analytics.read"), async (req, res, next) => {
  try {
    const storeIds = await accessibleStoreIds(req.user?.id, req.org.id, req.membership?.role);
    const { rows } = await query(
      `SELECT DATE(i.created_at) AS day, COUNT(*)::int AS invoices, COALESCE(SUM(i.total_amount),0)::float AS total
       FROM invoices i JOIN stores s ON s.id = i.store_id
       WHERE s.organization_id = $1 AND i.created_at >= NOW() - INTERVAL '30 days'
         AND ($2::int[] IS NULL OR i.store_id = ANY($2::int[]))
       GROUP BY 1 ORDER BY 1`,
      [req.org.id, storeIds]
    );
    res.json({ status: "ok", series: rows });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/orgs/:orgId/analytics/stores", loadOrg, requirePermission("analytics.read"), async (req, res, next) => {
  try {
    const storeIds = await accessibleStoreIds(req.user?.id, req.org.id, req.membership?.role);
    const { rows } = await query(
      `SELECT s.id, s.name,
              COUNT(i.id)::int AS invoice_count,
              COALESCE(AVG(CASE WHEN ii.matched_upc IS NOT NULL THEN 1.0 ELSE 0 END),0)::float AS match_rate
       FROM stores s
       LEFT JOIN invoices i ON i.store_id = s.id
       LEFT JOIN invoice_items ii ON ii.invoice_id = i.id
       WHERE s.organization_id = $1
         AND ($2::int[] IS NULL OR s.id = ANY($2::int[]))
       GROUP BY s.id
       ORDER BY invoice_count DESC`,
      [req.org.id, storeIds]
    );
    res.json({ status: "ok", stores: rows });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/orgs/:orgId/analytics/suppliers", loadOrg, requirePermission("analytics.read"), async (req, res, next) => {
  try {
    const storeIds = await accessibleStoreIds(req.user?.id, req.org.id, req.membership?.role);
    const { rows } = await query(
      `SELECT i.supplier, COUNT(*)::int AS invoices, COALESCE(SUM(i.total_amount),0)::float AS total
       FROM invoices i JOIN stores s ON s.id = i.store_id
       WHERE s.organization_id = $1 AND i.supplier IS NOT NULL
         AND ($2::int[] IS NULL OR i.store_id = ANY($2::int[]))
       GROUP BY 1 ORDER BY invoices DESC LIMIT 20`,
      [req.org.id, storeIds]
    );
    res.json({ status: "ok", suppliers: rows });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/orgs/:orgId/analytics/upc-corrections", loadOrg, requirePermission("analytics.read"), async (req, res, next) => {
  try {
    const storeIds = await accessibleStoreIds(req.user?.id, req.org.id, req.membership?.role);
    const { rows } = await query(
      `SELECT u.email, s.name AS store_name, COUNT(*)::int AS corrections
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       JOIN stores s ON s.id = i.store_id
       JOIN users u ON u.id = ii.corrected_by_user
       WHERE s.organization_id = $1 AND ii.corrected_by_user IS NOT NULL
         AND ($2::int[] IS NULL OR i.store_id = ANY($2::int[]))
       GROUP BY u.email, s.name
       ORDER BY corrections DESC`,
      [req.org.id, storeIds]
    );
    res.json({ status: "ok", corrections: rows });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/orgs/:orgId/audit-logs", loadOrg, requirePermission("audit.read"), async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT a.*, u.email FROM audit_logs a
       LEFT JOIN users u ON u.id = a.user_id
       WHERE a.organization_id = $1
       ORDER BY a.created_at DESC LIMIT 100`,
      [req.org.id]
    );
    res.json({ status: "ok", logs: rows });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.post("/orgs/:orgId/catalog/import", loadOrg, requirePermission("org.update"), async (req, res, next) => {
  try {
    const csv = String(req.body.csv || req.body.text || "");
    if (!csv.trim()) throw new AppError("Paste a CSV with gtin, product_name, size, and flavor columns.");
    const source = String(req.body.source || "supplier").replace(/[^a-z0-9_]+/gi, "_").slice(0, 40) || "supplier";
    const { importSupplierCatalog } = await import("../services/supplierCatalogService.js");
    const result = await importSupplierCatalog({
      csvText: csv,
      source: source.startsWith("supplier") ? source : `supplier_${source}`,
      organizationId: req.org.id,
      filename: req.body.filename || "upload.csv",
      createdBy: req.user.id,
      rematch: true,
    });
    res.status(201).json({
      status: "ok",
      message: result.message,
      imported: result.imported,
      rejected: result.rejected,
      warnings: result.warnings,
      newly_matched: result.newly_matched,
      rematched: result.rematched,
      rejected_rows: result.rejected_rows,
    });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.post(
  "/admin/distributors/:distributorId/catalog/import",
  requirePermission("org.update"),
  catalogUpload.single("file"),
  async (req, res, next) => {
    try {
      const { importDistributorCatalog, ensureDistributor } = await import("../services/distributorCatalogService.js");
      let distributorId = req.params.distributorId;
      if (!/^\d+$/.test(String(distributorId))) {
        const created = await ensureDistributor({
          name: req.body?.distributor_name || distributorId,
          region: req.body?.region || "USA",
          categories: req.body?.categories || [],
        });
        distributorId = created.id;
      }
      const filename = req.body?.filename || req.file?.originalname || "distributor-catalog.csv";
      const csv = String(req.body?.csv || req.body?.text || "");
      if (!csv.trim() && !req.file?.buffer) throw new AppError("Upload a CSV or XLSX with item number, description, pack/size, and UPC.");
      const result = await importDistributorCatalog({
        distributorId,
        csvText: csv || (req.file && !/\.xlsx$/i.test(filename) ? req.file.buffer.toString("utf8") : ""),
        buffer: req.file?.buffer || null,
        organizationId: req.org?.id || req.body?.organization_id || null,
        filename,
        createdBy: req.user?.id || null,
        rematch: req.body?.rematch !== "false" && req.body?.rematch !== false,
      });
      res.status(201).json({ status: "ok", ...result });
    } catch (err) {
      next(err);
    }
  }
);

analyticsRouter.get("/orgs/:orgId/catalog/quality", loadOrg, requirePermission("analytics.read"), async (req, res, next) => {
  try {
    const { metadataQualityAudit } = await import("../scripts/metadataQualityAudit.js");
    const report = await metadataQualityAudit({
      category: req.query.category,
      region: req.query.region,
    });
    res.json({ status: "ok", report });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/orgs/:orgId/catalog/validation-failures", loadOrg, requirePermission("analytics.read"), async (req, res, next) => {
  try {
    const { listValidationFailures } = await import("../services/catalogValidationService.js");
    const data = await listValidationFailures({
      limit: Number(req.query.limit) || 50,
      offset: Number(req.query.offset) || 0,
      type: req.query.type,
    });
    res.json({ status: "ok", ...data });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/orgs/:orgId/catalog/health", loadOrg, requirePermission("analytics.read"), async (req, res, next) => {
  try {
    const { catalogHealthCounts, qualityScore } = await import("../services/catalogValidationService.js");
    const counts = await catalogHealthCounts();
    const latest = (
      await query(
        `SELECT period, scanned, issues_found, data_quality_score, created_at
         FROM catalog_health_snapshots
         ORDER BY created_at DESC LIMIT 5`
      )
    ).rows;
    res.json({
      status: "ok",
      counts,
      data_quality_score: qualityScore(counts),
      snapshots: latest,
    });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/admin/distributors", requirePermission("org.update"), async (_req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT s.id, s.supplier_name, s.region, s.source, s.confidence,
              COUNT(c.id)::int AS catalog_items
       FROM regional_suppliers s
       LEFT JOIN distributor_catalog_items c ON c.distributor_id = s.id
       GROUP BY s.id
       ORDER BY s.supplier_name`
    );
    res.json({ status: "ok", distributors: rows });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get(
  "/orgs/:orgId/stores/:storeId/needs-scan",
  loadOrg,
  loadStoreById,
  requirePermission("catalog.scan"),
  async (req, res, next) => {
    try {
      const { listNeedsScan } = await import("../services/catalogScanService.js");
      const items = await listNeedsScan({ storeId: req.store.id, limit: req.query.limit });
      res.json({ status: "ok", items });
    } catch (err) {
      next(err);
    }
  }
);

analyticsRouter.post(
  "/orgs/:orgId/stores/:storeId/catalog-scans/preview",
  loadOrg,
  loadStoreById,
  requirePermission("catalog.scan"),
  async (req, res, next) => {
    try {
      const { previewCatalogScan } = await import("../services/catalogScanService.js");
      const preview = await previewCatalogScan({
        barcode: req.body?.barcode || req.body?.upc || req.body?.gtin,
        photoBase64: req.body?.photo || req.body?.image || req.body?.photo_base64,
        mediaType: req.body?.media_type || "image/jpeg",
        invoiceItemId: req.body?.invoice_item_id || null,
      });
      res.json({ status: "ok", preview });
    } catch (err) {
      next(err);
    }
  }
);

analyticsRouter.post(
  "/orgs/:orgId/stores/:storeId/catalog-scans",
  loadOrg,
  loadStoreById,
  requirePermission("catalog.scan"),
  async (req, res, next) => {
    try {
      const { confirmCatalogScan } = await import("../services/catalogScanService.js");
      const result = await confirmCatalogScan({
        userId: req.user?.id,
        storeId: req.store.id,
        orgId: req.org.id,
        barcode: req.body?.barcode || req.body?.upc || req.body?.gtin,
        brand: req.body?.brand,
        productName: req.body?.product_name || req.body?.item_name,
        size: req.body?.size || req.body?.pack_size,
        photoBase64: req.body?.photo || req.body?.image || req.body?.photo_base64,
        mediaType: req.body?.media_type || "image/jpeg",
        invoiceItemId: req.body?.invoice_item_id || null,
        catalogGapId: req.body?.catalog_gap_id || null,
        sku: req.body?.sku,
      });
      res.status(201).json({ status: "ok", ...result });
    } catch (err) {
      next(err);
    }
  }
);

analyticsRouter.get("/orgs/:orgId/admin/gaps", loadOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    const { unmatchedGapReport } = await import("../services/gapDashboardService.js");
    const report = await unmatchedGapReport({ days: req.query.days, limit: req.query.limit });
    res.json({ status: "ok", ...report });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/orgs/:orgId/admin/gaps/export", loadOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    const { unmatchedGapReport, gapsToCsv } = await import("../services/gapDashboardService.js");
    const report = await unmatchedGapReport({ days: req.query.days, limit: 300 });
    const csv = gapsToCsv(report);
    res.setHeader("content-type", "text/csv");
    res.setHeader("content-disposition", "attachment; filename=unmatched-gaps.csv");
    res.send(csv);
  } catch (err) {
    next(err);
  }
});

analyticsRouter.post("/orgs/:orgId/admin/gaps/assign", loadOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    const { assignGapGtin } = await import("../services/gapDashboardService.js");
    const result = await assignGapGtin({
      itemName: req.body?.item_name,
      size: req.body?.size,
      sku: req.body?.sku,
      gtin: req.body?.gtin || req.body?.upc,
      distributorName: req.body?.distributor_name,
      distributorId: req.body?.distributor_id,
    });
    res.json({ status: "ok", ...result });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/orgs/:orgId/admin/gtin-review", loadOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    const { listGtinReview, listHarvestDecodes } = await import("../services/gapDashboardService.js");
    const [review, decodes] = await Promise.all([
      listGtinReview({ status: req.query.status || "pending", limit: req.query.limit }),
      listHarvestDecodes({ limit: 20 }),
    ]);
    res.json({ status: "ok", review, harvest_decodes: decodes });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.post("/orgs/:orgId/admin/gtin-review/:reviewId", loadOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    const { reviewGtin } = await import("../services/gapDashboardService.js");
    const row = await reviewGtin(req.params.reviewId, {
      status: req.body?.status,
      reviewerNote: req.body?.note,
    });
    res.json({ status: "ok", review: row });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get("/orgs/:orgId/admin/catalog-conflicts", loadOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    const { listCatalogConflicts } = await import("../services/gapDashboardService.js");
    const conflicts = await listCatalogConflicts({ status: req.query.status || "pending" });
    res.json({ status: "ok", conflicts });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.post("/orgs/:orgId/admin/catalog-conflicts/:conflictId", loadOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    const { resolveCatalogConflict } = await import("../services/gapDashboardService.js");
    const conflict = await resolveCatalogConflict(req.params.conflictId, {
      status: req.body?.status,
      gtin: req.body?.gtin,
    });
    res.json({ status: "ok", conflict });
  } catch (err) {
    next(err);
  }
});
