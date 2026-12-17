import express from "express";
import { query } from "../lib/db.js";
import { requireAuth, loadOrg } from "../middleware/auth.js";
import { requirePermission } from "../middleware/permissions.js";
import { audit } from "../middleware/audit.js";
import { generateApiKey, hashSecret } from "../utils/crypto.js";
import { AppError } from "../utils/errors.js";
import { enqueueWebhook, newWebhookSecret } from "../services/webhookService.js";

export const keysRouter = express.Router();
keysRouter.use(requireAuth);

keysRouter.get("/orgs/:orgId/api-keys", loadOrg, requirePermission("keys.read"), async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT id, name, key_prefix, permissions, last_used, created_at, rotated_at, revoked_at
       FROM api_keys WHERE organization_id = $1 ORDER BY created_at DESC`,
      [req.org.id]
    );
    res.json({ status: "ok", keys: rows });
  } catch (err) {
    next(err);
  }
});

keysRouter.post("/orgs/:orgId/api-keys", loadOrg, requirePermission("keys.write"), audit("api_key_created"), async (req, res, next) => {
  try {
    const raw = generateApiKey();
    const key_hash = await hashSecret(raw);
    const key_prefix = raw.slice(0, 16);
    const permissions = req.body.permissions || ["read_invoices"];
    const { rows } = await query(
      `INSERT INTO api_keys (organization_id, name, key_hash, key_prefix, permissions, rotated_at)
       VALUES ($1,$2,$3,$4,$5::jsonb, NOW()) RETURNING id, name, key_prefix, permissions, created_at`,
      [req.org.id, req.body.name || "POS key", key_hash, key_prefix, JSON.stringify(permissions)]
    );
    res.status(201).json({ status: "ok", key: rows[0], secret: raw, warning: "Store this key now. It will not be shown again." });
  } catch (err) {
    next(err);
  }
});

keysRouter.delete("/orgs/:orgId/api-keys/:keyId", loadOrg, requirePermission("keys.write"), audit("api_key_revoked"), async (req, res, next) => {
  try {
    await query("UPDATE api_keys SET revoked_at = NOW() WHERE id = $1 AND organization_id = $2", [
      req.params.keyId,
      req.org.id,
    ]);
    res.json({ status: "ok" });
  } catch (err) {
    next(err);
  }
});

export const webhookRouter = express.Router();
webhookRouter.use(requireAuth);

webhookRouter.get("/orgs/:orgId/webhooks", loadOrg, requirePermission("webhooks.read"), async (req, res, next) => {
  try {
    const { rows } = await query(
      `SELECT id, url, events, active, created_at FROM webhooks WHERE organization_id = $1 ORDER BY created_at DESC`,
      [req.org.id]
    );
    res.json({ status: "ok", webhooks: rows });
  } catch (err) {
    next(err);
  }
});

webhookRouter.post("/orgs/:orgId/webhooks", loadOrg, requirePermission("webhooks.write"), audit("webhook_created"), async (req, res, next) => {
  try {
    if (!req.body.url) throw new AppError("url is required.");
    const secret = newWebhookSecret();
    const events = req.body.events || ["invoice_processed"];
    const { rows } = await query(
      `INSERT INTO webhooks (organization_id, url, events, secret) VALUES ($1,$2,$3,$4) RETURNING id, url, events, active, created_at`,
      [req.org.id, req.body.url, events, secret]
    );
    res.status(201).json({ status: "ok", webhook: rows[0], secret, warning: "Store this signing secret now." });
  } catch (err) {
    next(err);
  }
});

webhookRouter.patch("/orgs/:orgId/webhooks/:hookId", loadOrg, requirePermission("webhooks.write"), async (req, res, next) => {
  try {
    const { rows } = await query(
      `UPDATE webhooks SET url = COALESCE($1, url), events = COALESCE($2, events), active = COALESCE($3, active)
       WHERE id = $4 AND organization_id = $5
       RETURNING id, url, events, active, created_at`,
      [req.body.url || null, req.body.events || null, typeof req.body.active === "boolean" ? req.body.active : null, req.params.hookId, req.org.id]
    );
    res.json({ status: "ok", webhook: rows[0] });
  } catch (err) {
    next(err);
  }
});

webhookRouter.delete("/orgs/:orgId/webhooks/:hookId", loadOrg, requirePermission("webhooks.write"), async (req, res, next) => {
  try {
    await query("DELETE FROM webhooks WHERE id = $1 AND organization_id = $2", [req.params.hookId, req.org.id]);
    res.json({ status: "ok" });
  } catch (err) {
    next(err);
  }
});

webhookRouter.post("/webhooks/test", async (req, res, next) => {
  try {
    const orgId = Number(req.body.org_id || req.org?.id || req.jwt?.org_id);
    if (!orgId) throw new AppError("org_id is required.");
    await enqueueWebhook(orgId, req.body.event || "invoice_processed", {
      test: true,
      organization_id: orgId,
    });
    res.json({ status: "ok", message: "Test payload queued." });
  } catch (err) {
    next(err);
  }
});
