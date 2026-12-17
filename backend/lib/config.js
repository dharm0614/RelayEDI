import { requireClaudeApiKey } from "./claudeApiKey.js";

export const REDIS_PREFIX = "invoice_ocr:";
export const UPC_CACHE_KEY = `${REDIS_PREFIX}upc_catalog`;
export const UPC_CACHE_TTL_SECONDS = 60 * 60 * 24 * 30;
export const SUB_CACHE_TTL_SECONDS = 5 * 60;
export const JOB_QUEUE_KEY = `${REDIS_PREFIX}jobs`;
export const GAP_QUEUE_KEY = `${REDIS_PREFIX}jobs:gap`;
export const BIGQUERY_DATASET = "invoice_ocr_analytics";
export const STRIPE_PRODUCT_NAME = "Invoice OCR";
export const MONTHLY_PRICE_CENTS = 10000;

export function subscriptionCacheKey(userId) {
  return `${REDIS_PREFIX}sub:${userId}`;
}

export function assertAppConfig() {
  const secret = process.env.JWT_SECRET || "";
  if (secret.length < 16) {
    throw new Error("Set JWT_SECRET to a unique 16+ character secret for Relay.");
  }

  const dataset = process.env.BIGQUERY_DATASET_ID || BIGQUERY_DATASET;
  if (dataset !== BIGQUERY_DATASET) {
    throw new Error("BIGQUERY_DATASET_ID must be invoice_ocr_analytics.");
  }

  requireClaudeApiKey("Web service");
}

export function publicConfig() {
  return {
    app_name: process.env.APP_NAME || "Relay",
    monthly_price_cents: MONTHLY_PRICE_CENTS,
    stripe_publishable_key: process.env.STRIPE_PUBLISHABLE_KEY || "",
    billing_live:
      /^(sk_live_|sk_test_)/.test(process.env.STRIPE_SECRET_KEY || "") && process.env.ALLOW_DEMO_BILLING !== "true",
    dataset: process.env.BIGQUERY_DATASET_ID || BIGQUERY_DATASET,
  };
}
