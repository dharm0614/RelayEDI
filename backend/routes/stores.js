import express from "express";
import { query } from "../lib/db.js";
import { requireAuth, loadOrg, loadStoreById, checkStoreAccess } from "../middleware/auth.js";
import { requirePermission, requireRole, requireOrgAdmin } from "../middleware/permissions.js";
import { audit } from "../middleware/audit.js";
import { AppError } from "../utils/errors.js";
import { TIERS } from "../utils/validators.js";
import { encryptSecret, decryptSecret, maskSecret } from "../utils/crypto.js";
import { testPosConnection } from "../services/posIntegrationService.js";
import {
  activateDemoStore,
  billingPortalUrl,
  createStoreSubscription,
  demoBillingAllowed,
  listStripeInvoicesForStore,
} from "../services/stripeService.js";
import { calculateMonthlyBill, listAccessibleStores } from "../services/accessControl.js";

export const storeRouter = express.Router();
storeRouter.use(requireAuth);

const POS_OPTIONS = ["modisoft", "square", "toast", "csv"];

function publicStore(store) {
  if (!store) return store;
  const { pos_api_key_encrypted, pos_config_encrypted, ...rest } = store;
  let config = {};
  try {
    config = JSON.parse(decryptSecret(pos_config_encrypted) || "{}");
  } catch {
    config = {};
  }
  return {
    ...rest,
    connected_pos_system: store.connected_pos_system || store.pos_system,
    pos_sync_enabled: Boolean(store.pos_sync_enabled),
    has_pos_key: Boolean(pos_api_key_encrypted),
    pos_key_masked: pos_api_key_encrypted ? maskSecret(decryptSecret(pos_api_key_encrypted) || "configured") : "",
    pos_config: {
      apiUrl: config.apiUrl || "",
      restaurantGuid: config.restaurantGuid || "",
      locationId: config.locationId || "",
    },
  };
}

storeRouter.get("/orgs/:orgId/stores", loadOrg, requirePermission("stores.read"), async (req, res, next) => {
  try {
    const rows = await listAccessibleStores(req.user?.id, req.org.id, req.membership.role);
    const billing = await calculateMonthlyBill(req.org.id);
    res.json({ status: "ok", stores: rows.map(publicStore), billing });
  } catch (err) {
    next(err);
  }
});

storeRouter.post("/orgs/:orgId/stores", loadOrg, requirePermission("stores.write"), requireOrgAdmin, audit("store_created"), async (req, res, next) => {
  try {
    const count = (await query("SELECT COUNT(*)::int AS c FROM stores WHERE organization_id = $1 AND active", [req.org.id])).rows[0].c;
    const limit = TIERS[req.org.tier]?.stores ?? 5;
    if (count >= limit) throw new AppError(`This ${req.org.tier} plan includes ${limit} stores.`);
    const pos = POS_OPTIONS.includes(req.body.pos_system) ? req.body.pos_system : "modisoft";
    const { rows } = await query(
      `INSERT INTO stores (organization_id, name, address, phone, pos_system)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [
        req.org.id,
        req.body.name || "New store",
        req.body.address || req.body.location || null,
        req.body.phone || req.body.contact || null,
        pos,
      ]
    );
    const billing = await calculateMonthlyBill(req.org.id);
    res.status(201).json({
      status: "ok",
      store: publicStore(rows[0]),
      billing,
      billing_message: `You now have ${billing.store_count} store${billing.store_count === 1 ? "" : "s"} = $${billing.monthly_bill_cents / 100}/mo`,
    });
  } catch (err) {
    next(err);
  }
});

storeRouter.patch("/orgs/:orgId/stores/:storeId", loadOrg, checkStoreAccess, requirePermission("stores.write"), requireOrgAdmin, audit("store_updated"), async (req, res, next) => {
  try {
    const pos = req.body.pos_system;
    const { rows } = await query(
      `UPDATE stores SET
         name = COALESCE($1, name),
         address = COALESCE($2, address),
         phone = COALESCE($3, phone),
         pos_system = COALESCE($4, pos_system),
         active = COALESCE($5, active)
       WHERE id = $6 AND organization_id = $7 RETURNING *`,
      [
        req.body.name || null,
        req.body.address || null,
        req.body.phone || null,
        POS_OPTIONS.includes(pos) ? pos : null,
        typeof req.body.active === "boolean" ? req.body.active : null,
        req.params.storeId,
        req.org.id,
      ]
    );
    if (!rows[0]) throw new AppError("Store not found.", 404);
    res.json({ status: "ok", store: publicStore(rows[0]) });
  } catch (err) {
    next(err);
  }
});

storeRouter.get("/stores/:storeId/billing", loadStoreById, requireRole("owner", "admin"), async (req, res, next) => {
  try {
    const invoices = await listStripeInvoicesForStore(req.store, req.org);
    res.json({
      status: "ok",
      store: req.store,
      subscription_status: req.store.subscription_status || "none",
      stripe_subscription_id: req.store.stripe_subscription_id,
      current_period_end: req.store.current_period_end,
      monthly_price_cents: 10000,
      invoices,
    });
  } catch (err) {
    next(err);
  }
});

storeRouter.post(
  "/stores/:storeId/subscribe",
  loadStoreById,
  requireRole("owner", "admin"),
  audit("store_subscription_started"),
  async (req, res, next) => {
    try {
      if (req.store.subscription_status === "active") {
        return res.json({ status: "ok", already_active: true, store: req.store });
      }
      const result = await createStoreSubscription({ store: req.store, org: req.org, user: req.user });
      const store = (await query("SELECT * FROM stores WHERE id = $1", [req.store.id])).rows[0];
      res.json({ status: "ok", store, ...result });
    } catch (err) {
      next(err);
    }
  }
);

storeRouter.post(
  "/stores/:storeId/billing/demo-activate",
  loadStoreById,
  requireRole("owner", "admin"),
  audit("store_subscription_activated"),
  async (req, res, next) => {
    try {
      if (!demoBillingAllowed()) {
        throw new AppError("Live billing is on. Complete card checkout to activate this store.", 400);
      }
      if (req.store.subscription_status !== "active") {
        await activateDemoStore(req.store, req.user);
      }
      const store = (await query("SELECT * FROM stores WHERE id = $1", [req.store.id])).rows[0];
      res.json({ status: "ok", message: "Relay activated", subscription_status: store.subscription_status, store });
    } catch (err) {
      next(err);
    }
  }
);

storeRouter.post("/stores/:storeId/billing/portal", loadStoreById, requireRole("owner", "admin"), async (req, res, next) => {
  try {
    const url = await billingPortalUrl(req.org, req.store);
    res.json({ status: "ok", url });
  } catch (err) {
    next(err);
  }
});

storeRouter.delete("/orgs/:orgId/stores/:storeId", loadOrg, checkStoreAccess, requirePermission("stores.write"), requireOrgAdmin, audit("store_deactivated"), async (req, res, next) => {
  try {
    await query("UPDATE stores SET active = FALSE WHERE id = $1 AND organization_id = $2", [
      req.params.storeId,
      req.org.id,
    ]);
    const billing = await calculateMonthlyBill(req.org.id);
    res.json({
      status: "ok",
      billing,
      billing_message: `You now have ${billing.store_count} store${billing.store_count === 1 ? "" : "s"} = $${billing.monthly_bill_cents / 100}/mo`,
    });
  } catch (err) {
    next(err);
  }
});

storeRouter.get("/orgs/:orgId/stores/:storeId/config", loadOrg, checkStoreAccess, requirePermission("stores.read"), async (req, res, next) => {
  try {
    const store = (
      await query("SELECT * FROM stores WHERE id = $1 AND organization_id = $2", [
        req.params.storeId,
        req.org.id,
      ])
    ).rows[0];
    if (!store) throw new AppError("Store not found.", 404);
    const pub = publicStore(store);
    res.json({
      status: "ok",
      store: pub,
      pos: {
        system: pub.connected_pos_system || pub.pos_system,
        configured: pub.has_pos_key || pub.connected_pos_system === "csv",
        sync_enabled: pub.pos_sync_enabled,
      },
    });
  } catch (err) {
    next(err);
  }
});

storeRouter.get("/stores/:storeId/pos", loadStoreById, requirePermission("stores.read"), async (req, res, next) => {
  try {
    const logs = (
      await query(
        `SELECT id, pos_system, status, error_message, created_at
         FROM pos_sync_logs WHERE store_id = $1 ORDER BY created_at DESC LIMIT 25`,
        [req.store.id]
      )
    ).rows;
    res.json({ status: "ok", store: publicStore(req.store), logs });
  } catch (err) {
    next(err);
  }
});

storeRouter.put(
  "/stores/:storeId/pos",
  loadStoreById,
  requireRole("owner", "admin"),
  audit("pos_connected"),
  async (req, res, next) => {
    try {
      const system = POS_OPTIONS.includes(req.body.connected_pos_system || req.body.pos_system)
        ? req.body.connected_pos_system || req.body.pos_system
        : "modisoft";
      const existingKey = req.store.pos_api_key_encrypted;
      const nextKey =
        req.body.api_key || req.body.pos_api_key
          ? encryptSecret(req.body.api_key || req.body.pos_api_key)
          : existingKey;
      let config = {};
      try {
        config = JSON.parse(decryptSecret(req.store.pos_config_encrypted) || "{}");
      } catch {
        config = {};
      }
      if (req.body.api_url !== undefined) config.apiUrl = String(req.body.api_url || "");
      if (req.body.restaurant_guid !== undefined) config.restaurantGuid = String(req.body.restaurant_guid || "");
      if (req.body.location_id !== undefined) config.locationId = String(req.body.location_id || "");
      const enabled = req.body.pos_sync_enabled !== undefined ? Boolean(req.body.pos_sync_enabled) : true;
      const { rows } = await query(
        `UPDATE stores SET
           pos_system = $1,
           connected_pos_system = $1,
           pos_api_key_encrypted = $2,
           pos_config_encrypted = $3,
           pos_sync_enabled = $4
         WHERE id = $5 RETURNING *`,
        [system, nextKey, encryptSecret(JSON.stringify(config)), enabled, req.store.id]
      );
      res.json({ status: "ok", store: publicStore(rows[0]) });
    } catch (err) {
      next(err);
    }
  }
);

storeRouter.post("/stores/:storeId/pos/test", loadStoreById, requireRole("owner", "admin"), async (req, res, next) => {
  try {
    const result = await testPosConnection(req.store);
    res.json({ status: result.status === "ok" ? "ok" : "error", ...result });
  } catch (err) {
    next(err);
  }
});
