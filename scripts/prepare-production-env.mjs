/**
 * Sync gitignored env files from backend/.env. Never prints secret values.
 */
import fs from "fs";
import crypto from "crypto";
import path from "path";

const backendEnv = path.resolve("backend/.env");
const railwayEnv = path.resolve("backend/.env.railway");
const frontendEnv = path.resolve("frontend/.env");

function parseEnv(text) {
  const map = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    map[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
  }
  return map;
}

function serialize(map, header) {
  const lines = [header];
  for (const [key, value] of Object.entries(map)) {
    lines.push(`${key}=${value ?? ""}`);
  }
  return `${lines.join("\n")}\n`;
}

function present(value) {
  return Boolean(value && !/your_key|xxx|generate-a-new|sk_live_or|placeholder/i.test(value));
}

const current = parseEnv(fs.readFileSync(backendEnv, "utf8"));
const report = { updated: [], missing: [], ready: [] };

if (!current.JWT_SECRET || current.JWT_SECRET.length < 32 || /generate-a-new|changeme|placeholder/i.test(current.JWT_SECRET)) {
  current.JWT_SECRET = crypto.randomBytes(32).toString("hex");
  report.updated.push("JWT_SECRET");
}

current.STRIPE_INVOICE_OCR_PRODUCT_ID = current.STRIPE_INVOICE_OCR_PRODUCT_ID || "prod_V7VIOxXCTWByNA";
current.STRIPE_INVOICE_OCR_PRICE_ID = current.STRIPE_INVOICE_OCR_PRICE_ID || "price_1U7GIMKwurkmZm0gpdyxC0Wz";
current.BIGQUERY_DATASET_ID = current.BIGQUERY_DATASET_ID || "invoice_ocr_analytics";
current.APP_NAME = current.APP_NAME || "Invoice OCR";
current.GO_UPC_API_BASE = current.GO_UPC_API_BASE || "https://go-upc.com/api/v1/code";

const required = [
  "DATABASE_URL",
  "JWT_SECRET",
  "CLAUDE_API_KEY",
  "GO_UPC_API_KEY",
  "STRIPE_SECRET_KEY",
  "STRIPE_PUBLISHABLE_KEY",
  "STRIPE_INVOICE_OCR_PRODUCT_ID",
  "STRIPE_INVOICE_OCR_PRICE_ID",
  "RESEND_API_KEY",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "BIGQUERY_DATASET_ID",
];

for (const key of required) {
  if (present(current[key])) report.ready.push(key);
  else report.missing.push(key);
}

const local = { ...current };
local.PORT = local.PORT || "3001";
local.NODE_ENV = local.NODE_ENV || "development";
local.ALLOW_DEMO_BILLING = local.ALLOW_DEMO_BILLING || "true";
local.FRONTEND_URL = local.FRONTEND_URL || "http://127.0.0.1:43123";
fs.writeFileSync(backendEnv, serialize(local, "# Invoice OCR local workspace — gitignored"));

const railway = { ...current };
railway.NODE_ENV = "production";
railway.PORT = "3000";
railway.ALLOW_DEMO_BILLING = "false";
if (!present(railway.FRONTEND_URL) || /127\.0\.0\.1|localhost/.test(railway.FRONTEND_URL)) {
  railway.FRONTEND_URL = "https://invoice-ocr-frontend.vercel.app";
}
fs.writeFileSync(railwayEnv, serialize(railway, "# Railway copy — gitignored. Set FRONTEND_URL to the real Vercel origin after deploy."));

const frontend = {
  VITE_API_URL: "http://127.0.0.1:3001",
  VITE_API_BASE_URL: "http://127.0.0.1:3001",
  VITE_STRIPE_PUBLISHABLE_KEY: current.STRIPE_PUBLISHABLE_KEY || "",
};
fs.writeFileSync(frontendEnv, serialize(frontend, "# Local Vite — gitignored. Vercel build uses dashboard env vars."));

console.log(JSON.stringify(report, null, 2));
