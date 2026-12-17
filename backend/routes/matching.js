import express from "express";
import { query } from "../lib/db.js";
import { requireAuth, loadOrg } from "../middleware/auth.js";
import { requirePermission } from "../middleware/permissions.js";
import { AppError } from "../utils/errors.js";
import {
  createAliasRule,
  deleteAliasRule,
  deleteSizeConversion,
  detectSupplier,
  listAliasRules,
  listAuditRules,
  listCategories,
  listSizeConversions,
  listSuppliers,
  matchingPrefsFrom,
  saveMatchingPrefs,
  updateAliasRule,
  upsertSizeConversion,
} from "../services/matchingRulesService.js";
import { runAuditQuality } from "../services/matchingQualityService.js";

export const matchingRouter = express.Router();
matchingRouter.use(requireAuth);

const ALIAS_TYPES = new Set(["flavor", "brand", "spelling", "size", "code", "subregion"]);

function publicSupplier(row, prefs) {
  const enabledIds = prefs.enabled_supplier_ids;
  return {
    ...row,
    enabled: enabledIds == null ? true : enabledIds.includes(Number(row.id)),
  };
}

matchingRouter.get("/categories", async (_req, res, next) => {
  try {
    const categories = await listCategories();
    const regions = [...new Set(categories.map((row) => row.region))];
    const names = [...new Set(categories.map((row) => row.category_name))];
    res.json({ status: "ok", categories, regions, category_names: names });
  } catch (err) {
    next(err);
  }
});

matchingRouter.get("/matching/framework", async (req, res, next) => {
  try {
    const categories = await listCategories();
    const suppliers = await listSuppliers();
    res.json({
      status: "ok",
      categories,
      regions: [...new Set(categories.map((row) => row.region))],
      category_names: [...new Set(categories.map((row) => row.category_name))],
      suppliers,
    });
  } catch (err) {
    next(err);
  }
});

matchingRouter.get("/suppliers/detect", async (req, res, next) => {
  try {
    const hit = await detectSupplier(req.query.name || req.query.supplier);
    res.json({ status: "ok", supplier: hit });
  } catch (err) {
    next(err);
  }
});

matchingRouter.get("/orgs/:orgId/matching", loadOrg, requirePermission("org.read"), async (req, res, next) => {
  try {
    const prefs = matchingPrefsFrom(req.org);
    const [categories, suppliers, aliases, conversions, auditRules] = await Promise.all([
      listCategories(),
      listSuppliers({ region: prefs.region }),
      listAliasRules({
        category: req.query.category || prefs.categories[0],
        region: req.query.region || prefs.region,
        organizationId: req.org.id,
        includeInactive: true,
      }),
      listSizeConversions({ region: req.query.region || prefs.region, organizationId: req.org.id }),
      listAuditRules({ category: req.query.category || prefs.categories[0] }),
    ]);
    res.json({
      status: "ok",
      prefs,
      categories,
      suppliers: suppliers.map((row) => publicSupplier(row, prefs)),
      aliases,
      conversions,
      audit_rules: auditRules,
    });
  } catch (err) {
    next(err);
  }
});

matchingRouter.patch("/orgs/:orgId/matching", loadOrg, requirePermission("org.update"), async (req, res, next) => {
  try {
    const org = await saveMatchingPrefs(req.org, req.body || {});
    res.json({ status: "ok", organization: org, prefs: matchingPrefsFrom(org) });
  } catch (err) {
    next(err);
  }
});

matchingRouter.get("/orgs/:orgId/suppliers", loadOrg, requirePermission("org.read"), async (req, res, next) => {
  try {
    const prefs = matchingPrefsFrom(req.org);
    const suppliers = await listSuppliers({ region: req.query.region || prefs.region, category: req.query.category });
    res.json({ status: "ok", suppliers: suppliers.map((row) => publicSupplier(row, prefs)) });
  } catch (err) {
    next(err);
  }
});

matchingRouter.patch("/orgs/:orgId/suppliers/:supplierId", loadOrg, requirePermission("org.update"), async (req, res, next) => {
  try {
    const prefs = matchingPrefsFrom(req.org);
    const all = await listSuppliers();
    const current = prefs.enabled_supplier_ids == null ? all.map((row) => row.id) : prefs.enabled_supplier_ids;
    const id = Number(req.params.supplierId);
    const enabled = req.body.enabled !== false;
    const next = enabled ? [...new Set([...current, id])] : current.filter((item) => item !== id);
    const org = await saveMatchingPrefs(req.org, { ...prefs, enabled_supplier_ids: next });
    res.json({ status: "ok", prefs: matchingPrefsFrom(org) });
  } catch (err) {
    next(err);
  }
});

function aliasPayload(body) {
  const alias_type = String(body.alias_type || "").trim();
  if (!ALIAS_TYPES.has(alias_type)) throw new AppError("alias_type must be flavor, brand, spelling, size, code, or subregion.");
  const source_value = String(body.source_value || "").trim();
  const target_value = String(body.target_value || "").trim();
  if (!source_value || !target_value) throw new AppError("source_value and target_value are required.");
  return {
    category: String(body.category || "beverages").trim(),
    region: String(body.region || "Mexico").trim(),
    alias_type,
    source_value,
    target_value,
    priority: Number(body.priority || 1),
    active: body.active !== false,
  };
}

matchingRouter.get("/orgs/:orgId/alias-rules", loadOrg, requirePermission("org.read"), async (req, res, next) => {
  try {
    const prefs = matchingPrefsFrom(req.org);
    const aliases = await listAliasRules({
      category: req.query.category || prefs.categories[0],
      region: req.query.region || prefs.region,
      organizationId: req.org.id,
      includeInactive: true,
    });
    res.json({ status: "ok", aliases });
  } catch (err) {
    next(err);
  }
});

matchingRouter.post("/orgs/:orgId/alias-rules", loadOrg, requirePermission("org.update"), async (req, res, next) => {
  try {
    const row = await createAliasRule(aliasPayload(req.body || {}), req.org.id);
    res.status(201).json({ status: "ok", alias: row });
  } catch (err) {
    next(err);
  }
});

matchingRouter.patch("/orgs/:orgId/alias-rules/:id", loadOrg, requirePermission("org.update"), async (req, res, next) => {
  try {
    const row = await updateAliasRule(req.params.id, req.body || {}, req.org.id);
    if (!row) throw new AppError("Alias rule not found, or it is a system rule.", 404);
    res.json({ status: "ok", alias: row });
  } catch (err) {
    next(err);
  }
});

matchingRouter.delete("/orgs/:orgId/alias-rules/:id", loadOrg, requirePermission("org.update"), async (req, res, next) => {
  try {
    const ok = await deleteAliasRule(req.params.id, req.org.id);
    if (!ok) throw new AppError("Only custom (store) alias rules can be deleted.", 400);
    res.json({ status: "ok" });
  } catch (err) {
    next(err);
  }
});

matchingRouter.get("/settings/aliases", async (req, res, next) => {
  try {
    const org = (
      await query(
        `SELECT o.* FROM organizations o
         JOIN organization_members m ON m.organization_id = o.id
         WHERE m.user_id = $1 ORDER BY o.id LIMIT 1`,
        [req.user.id]
      )
    ).rows[0];
    if (!org) throw new AppError("Organization not found.", 404);
    req.org = org;
    const prefs = matchingPrefsFrom(org);
    const aliases = await listAliasRules({
      category: req.query.category || prefs.categories[0],
      region: req.query.region || prefs.region,
      organizationId: org.id,
      includeInactive: true,
    });
    res.json({ status: "ok", aliases });
  } catch (err) {
    next(err);
  }
});

matchingRouter.post("/settings/aliases", async (req, res, next) => {
  try {
    const org = (
      await query(
        `SELECT o.* FROM organizations o
         JOIN organization_members m ON m.organization_id = o.id
         WHERE m.user_id = $1 ORDER BY o.id LIMIT 1`,
        [req.user.id]
      )
    ).rows[0];
    if (!org) throw new AppError("Organization not found.", 404);
    const row = await createAliasRule(aliasPayload(req.body || {}), org.id);
    res.status(201).json({ status: "ok", alias: row });
  } catch (err) {
    next(err);
  }
});

matchingRouter.patch("/settings/aliases/:id", async (req, res, next) => {
  try {
    const org = (
      await query(
        `SELECT o.* FROM organizations o
         JOIN organization_members m ON m.organization_id = o.id
         WHERE m.user_id = $1 ORDER BY o.id LIMIT 1`,
        [req.user.id]
      )
    ).rows[0];
    if (!org) throw new AppError("Organization not found.", 404);
    const row = await updateAliasRule(req.params.id, req.body || {}, org.id);
    if (!row) throw new AppError("Alias rule not found, or it is a system rule.", 404);
    res.json({ status: "ok", alias: row });
  } catch (err) {
    next(err);
  }
});

matchingRouter.delete("/settings/aliases/:id", async (req, res, next) => {
  try {
    const org = (
      await query(
        `SELECT o.* FROM organizations o
         JOIN organization_members m ON m.organization_id = o.id
         WHERE m.user_id = $1 ORDER BY o.id LIMIT 1`,
        [req.user.id]
      )
    ).rows[0];
    if (!org) throw new AppError("Organization not found.", 404);
    const ok = await deleteAliasRule(req.params.id, org.id);
    if (!ok) throw new AppError("Only custom (store) alias rules can be deleted.", 400);
    res.json({ status: "ok" });
  } catch (err) {
    next(err);
  }
});

matchingRouter.get("/orgs/:orgId/size-conversions", loadOrg, requirePermission("org.read"), async (req, res, next) => {
  try {
    const prefs = matchingPrefsFrom(req.org);
    const conversions = await listSizeConversions({
      region: req.query.region || prefs.region,
      organizationId: req.org.id,
    });
    res.json({ status: "ok", conversions });
  } catch (err) {
    next(err);
  }
});

matchingRouter.post("/orgs/:orgId/size-conversions", loadOrg, requirePermission("org.update"), async (req, res, next) => {
  try {
    const from_unit = String(req.body.from_unit || "").trim();
    const to_unit = String(req.body.to_unit || "").trim();
    if (!from_unit || !to_unit || !req.body.conversion_factor) {
      throw new AppError("from_unit, to_unit, and conversion_factor are required.");
    }
    const row = await upsertSizeConversion(
      {
        from_unit,
        to_unit,
        region: req.body.region || "universal",
        conversion_factor: req.body.conversion_factor,
        tolerance_percent: req.body.tolerance_percent,
      },
      req.org.id
    );
    res.status(201).json({ status: "ok", conversion: row });
  } catch (err) {
    next(err);
  }
});

matchingRouter.delete("/orgs/:orgId/size-conversions/:id", loadOrg, requirePermission("org.update"), async (req, res, next) => {
  try {
    const ok = await deleteSizeConversion(req.params.id, req.org.id);
    if (!ok) throw new AppError("Only custom size conversions can be deleted.", 400);
    res.json({ status: "ok" });
  } catch (err) {
    next(err);
  }
});

matchingRouter.get("/orgs/:orgId/audit-quality", loadOrg, requirePermission("analytics.read"), async (req, res, next) => {
  try {
    const prefs = matchingPrefsFrom(req.org);
    const report = await runAuditQuality({
      category: req.query.category || prefs.categories[0],
      region: req.query.region || prefs.region,
      org: req.org,
    });
    res.json({ status: "ok", report });
  } catch (err) {
    next(err);
  }
});

matchingRouter.get("/audit-quality", async (req, res, next) => {
  try {
    const org = (
      await query(
        `SELECT o.* FROM organizations o
         JOIN organization_members m ON m.organization_id = o.id
         WHERE m.user_id = $1 ORDER BY o.id LIMIT 1`,
        [req.user.id]
      )
    ).rows[0];
    const prefs = matchingPrefsFrom(org);
    const report = await runAuditQuality({
      category: req.query.category || prefs.categories[0],
      region: req.query.region || prefs.region,
      org,
    });
    res.json({ status: "ok", report });
  } catch (err) {
    next(err);
  }
});

matchingRouter.get("/orgs/:orgId/outreach-templates", loadOrg, requirePermission("org.read"), async (req, res, next) => {
  try {
    const prefs = matchingPrefsFrom(req.org);
    const suppliers = (await listSuppliers({ region: req.query.region || prefs.region })).filter((row) => {
      if (prefs.enabled_supplier_ids == null) return true;
      return prefs.enabled_supplier_ids.includes(Number(row.id));
    });
    const templates = suppliers.map((supplier) => ({
      supplier_id: supplier.id,
      supplier_name: supplier.supplier_name,
      region: supplier.region,
      to: supplier.contact_email,
      subject: `${supplier.supplier_name} product catalog for ${supplier.region} convenience stores`,
      body: [
        `Hello ${supplier.supplier_name} trade / customer team,`,
        "",
        "Relay photographs supplier invoices and matches each line to a real GTIN so stores can import a CSV. We do not invent barcodes.",
        "",
        `We are matching ${Array.isArray(supplier.categories) ? supplier.categories.join(", ") : "products"} in ${supplier.region}. Could you send a current catalog with:`,
        "",
        `- ${(supplier.csv_columns_expected || ["gtin", "product_name", "size", "flavor"]).join(", ")}`,
        "",
        "CSV or Excel is ideal. We store only the GTIN, name, and size you print.",
        "",
        "Thank you,",
        "Relay",
      ].join("\n"),
    }));
    res.json({ status: "ok", templates });
  } catch (err) {
    next(err);
  }
});
