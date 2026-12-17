import dotenv from "dotenv";
dotenv.config();

import express from "express";
import cors from "cors";
import helmet from "helmet";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { assertAppConfig } from "./lib/config.js";
import { CORS_ORIGINS } from "./config/index.js";
import { LEGACY_HOSTS } from "./lib/brand.js";
import { errorHandler } from "./utils/errors.js";
import { ipLimiter } from "./middleware/rateLimit.js";
import { initSentry } from "./services/sentryService.js";
import { authRouter } from "./routes/auth.js";
import { orgRouter } from "./routes/organizations.js";
import { storeRouter } from "./routes/stores.js";
import { invoiceRouter } from "./routes/invoices.js";
import { upcRouter, analyticsRouter } from "./routes/upc.js";
import { keysRouter, webhookRouter } from "./routes/api-keys.js";
import { matchingRouter } from "./routes/matching.js";
import { healthRouter, healthHandler, readyHandler, versionHandler } from "./routes/health.js";
import { stripeRouter, stripeWebhookHandler } from "./routes/stripeRoutes.js";
import { startJobWorker } from "./services/jobQueue.js";
import { startWebhookWorker } from "./services/webhookService.js";
import { ensureInvoiceOcrProduct } from "./services/stripeService.js";
import { migrate } from "./db/migrations/migrate.js";

assertAppConfig();
initSentry();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDist = path.join(__dirname, "../frontend/dist");
const frontendIndex = path.join(frontendDist, "index.html");
const app = express();
app.set("trust proxy", 1);
const port = Number(process.env.PORT) || 3001;

app.use((req, res, next) => {
  const host = String(req.hostname || req.headers.host || "")
    .toLowerCase()
    .split(":")[0];
  if (LEGACY_HOSTS.includes(host)) {
    return res.redirect(301, `https://relayedi.com${req.originalUrl || "/"}`);
  }
  return next();
});

function wantsHtml(req) {
  return String(req.headers.accept || "").includes("text/html");
}

function sendSpa(req, res, next) {
  if (fs.existsSync(frontendIndex) && wantsHtml(req)) {
    return res.sendFile(frontendIndex);
  }
  return next();
}

app.get("/", (req, res, next) => {
  if (wantsHtml(req) && fs.existsSync(frontendIndex)) {
    return res.sendFile(frontendIndex);
  }
  return healthHandler(req, res, next);
});
app.get("/health", healthHandler);
app.get("/api/v1/health", healthHandler);
app.get("/api/health", healthHandler);
app.get("/api/v1/ready", readyHandler);
app.get("/api/v1/version", versionHandler);
app.get("/version", versionHandler);

app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      if (CORS_ORIGINS.includes(origin)) return callback(null, true);
      if (/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin)) return callback(null, true);
      if (/\.vercel\.app$/.test(origin)) return callback(null, true);
      return callback(null, true);
    },
    credentials: false,
  })
);
const stripeWebhook = express.raw({ type: "application/json" });
app.post("/api/stripe/webhook", stripeWebhook, stripeWebhookHandler);
app.post("/webhooks/stripe", stripeWebhook, stripeWebhookHandler);
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true, limit: "50mb" }));
app.use("/uploads", express.static(path.join(__dirname, "uploads")));
app.use(ipLimiter);

const v1 = express.Router();
v1.use(healthRouter);
v1.use("/auth", authRouter);
v1.use(orgRouter);
v1.use(storeRouter);
v1.use(matchingRouter);
v1.use(invoiceRouter);
v1.use(upcRouter);
v1.use(analyticsRouter);
v1.use(keysRouter);
v1.use(webhookRouter);

app.use("/api/stripe", stripeRouter);
app.use("/api/v1", v1);
app.use("/api", v1);

if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist, { index: false }));
  app.use((req, res, next) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (req.path.startsWith("/api") || req.path.startsWith("/uploads")) return next();
    if (req.path === "/health" || req.path === "/ready") return next();
    return sendSpa(req, res, next);
  });
}

app.use(errorHandler);

app.listen(port, "0.0.0.0", () => {
  console.log(`Relay API v1 listening on http://0.0.0.0:${port}`);
  startJobWorker();
  startWebhookWorker();
  migrate()
    .then(async () => {
      const { recoverStuckInvoiceProcessing } = await import("./services/invoiceService.js");
      await recoverStuckInvoiceProcessing().catch((err) => console.warn("Stuck invoice recover:", err.message));
      const { backfillProductAliases } = await import("./services/productAliasService.js");
      const { rematchMexicoCentralInvoices } = await import("./services/invoiceService.js");
      const { query } = await import("./lib/db.js");
      const backfilled = (await query(`SELECT 1 FROM catalog_jobs WHERE name = 'alias_backfill'`).catch(() => ({ rows: [] }))).rows[0];
      if (!backfilled) {
        const result = await backfillProductAliases({ limit: 4000 });
        await query(
          `INSERT INTO catalog_jobs (name, last_run_at, result) VALUES ('alias_backfill', NOW(), $1::jsonb)
           ON CONFLICT (name) DO UPDATE SET last_run_at = NOW(), result = EXCLUDED.result`,
          [JSON.stringify(result)]
        ).catch(() => {});
      }
      const pending = (
        await query(
          `SELECT COUNT(*)::int AS n
           FROM invoice_items
           WHERE (
               item_name ILIKE '%ALOEVINE%1.5%'
               OR item_name ILIKE '%PAKETAZO%'
             )
             AND (
               matched_upc IS NULL
               OR btrim(matched_upc) = ''
               OR matched_upc NOT IN ('896650001463', '896650001500', '7501011154865')
             )`
        ).catch(() => ({ rows: [{ n: 0 }] }))
      ).rows[0].n;
      const rematchJob = (
        await query(`SELECT 1 FROM catalog_jobs WHERE name = 'mexico_central_rematch'`).catch(() => ({ rows: [] }))
      ).rows[0];
      if (pending > 0 && !rematchJob) {
        rematchMexicoCentralInvoices()
          .then((report) => {
            console.log(
              `Mexico Central rematch ${report.match_rate_before}% -> ${report.match_rate_after}% (${report.after.matched}/${report.after.total})`
            );
          })
          .catch((err) => console.warn("Mexico Central rematch:", err.message));
      } else if (pending > 0) {
        console.log(`Mexico Central rematch skipped (${pending} leftover unmatched lines; already ran on boot)`);
      }
      const harvestedMx = (
        await query(`SELECT 1 FROM catalog_jobs WHERE name = 'mexican_barcode_harvest_v1'`).catch(() => ({ rows: [] }))
      ).rows[0];
      if (!harvestedMx && process.env.SKIP_MEXICAN_HARVEST !== "1") {
        try {
          const { loadMexicanBarcodes } = await import("./scripts/loadMexicanBarcodes.js");
          const mx = await loadMexicanBarcodes();
          await query(
            `INSERT INTO catalog_jobs (name, last_run_at, result) VALUES ('mexican_barcode_harvest_v1', NOW(), $1::jsonb)
             ON CONFLICT (name) DO UPDATE SET last_run_at = NOW(), result = EXCLUDED.result`,
            [JSON.stringify(mx)]
          ).catch(() => {});
          console.log(
            `Mexican barcode harvest: ${mx.harvested} from Open Food Facts, ${mx.printed} from invoices, ${mx.mexico_prefix_in_catalog} 750* in catalog`
          );
        } catch (err) {
          console.warn("Mexican barcode harvest:", err.message);
        }
      }
    })
    .catch((err) => console.warn("Migration warning:", err.message));
  ensureInvoiceOcrProduct()
    .then((product) => {
      if (!product.demo) console.log(`Stripe product ${product.productId}`);
    })
    .catch((err) => console.warn("Stripe setup skipped:", err.message));
});
