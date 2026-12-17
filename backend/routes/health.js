import express from "express";
import { pool } from "../lib/db.js";
import { getRedis } from "../services/cacheService.js";
import { isStripeConfigured } from "../services/stripeService.js";
import { publicConfig } from "../lib/config.js";
import { isGoUpcConfigured } from "../services/goUpcService.js";

export const healthRouter = express.Router();

/** Instant liveness — no I/O. Railway must get 200 before Postgres/Redis are ready. */
export function healthHandler(_req, res) {
  res.status(200).type("application/json").send('{"status":"ok"}');
}

/**
 * Public build marker so we can tell which commit is actually deployed.
 * Railway injects RAILWAY_GIT_COMMIT_SHA at build time. The feature flags are
 * hardcoded, so a stale build reports the old values even if the SHA is unknown.
 */
export function versionHandler(_req, res) {
  res.status(200).json({
    status: "ok",
    commit:
      process.env.RAILWAY_GIT_COMMIT_SHA ||
      process.env.GIT_COMMIT_SHA ||
      process.env.SOURCE_COMMIT ||
      "unknown",
    branch: process.env.RAILWAY_GIT_BRANCH || null,
    deployed_at: process.env.RAILWAY_DEPLOYMENT_ID ? new Date().toISOString() : null,
    features: {
      uom_allowlist: "BX|EA|CS|CT|PK|DL|RL",
      rl_parsing: true,
      distributor_catalog_import: true,
      ocr_retail_out_of_scope: true,
      abc_suggested_retail_when_present: true,
      serves_spa: true,
    },
  });
}

export async function readyHandler(_req, res) {
  let db = "disconnected";
  try {
    await pool.query("SELECT 1");
    db = "connected";
  } catch {
    db = "disconnected";
  }
  res.status(200).json({
    status: "ok",
    db,
    redis: getRedis() ? "configured" : "memory-fallback",
    stripe: isStripeConfigured() ? "configured" : "demo",
    version: "v1",
    database: db,
    go_upc: isGoUpcConfigured() ? "configured" : "demo-catalog",
    isolation: {
      database: "invoice_ocr_db",
      bigquery_dataset: publicConfig().dataset,
      stripe_product: process.env.STRIPE_INVOICE_OCR_PRODUCT_ID || "pending",
      redis_prefix: "invoice_ocr:",
    },
  });
}

healthRouter.get("/health", healthHandler);
healthRouter.get("/ready", readyHandler);
healthRouter.get("/version", versionHandler);
