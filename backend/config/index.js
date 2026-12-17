import { REDIS_PREFIX, STRIPE_PRODUCT_NAME, MONTHLY_PRICE_CENTS, BIGQUERY_DATASET } from "../lib/config.js";
import { PUBLIC_ORIGIN } from "../lib/brand.js";

export const CORS_ORIGINS = (process.env.FRONTEND_URL || `http://127.0.0.1:43123,${PUBLIC_ORIGIN}`)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

function stripTrailingSlash(value) {
  return String(value || "").trim().replace(/\/$/, "");
}

/** Railway's public HTTPS origin for this service, if the platform injected one. */
export function railwayPublicOrigin() {
  const raw = stripTrailingSlash(
    process.env.RAILWAY_PUBLIC_DOMAIN || process.env.RAILWAY_STATIC_URL || ""
  );
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) return raw;
  return `https://${raw}`;
}

/**
 * First public https origin from FRONTEND_URL (which may be a CORS list).
 * Localhost entries are skipped so a mixed CORS list cannot leak into emails.
 */
function publicHttpsOriginFromFrontendUrl() {
  return (process.env.FRONTEND_URL || "")
    .split(",")
    .map((s) => stripTrailingSlash(s))
    .find((origin) => /^https:\/\/(?!localhost\b|127\.0\.0\.1\b)/i.test(origin)) || "";
}

/**
 * Origin used in verification, invite, and Stripe billing-portal return links.
 *
 * Preference: APP_PUBLIC_URL, then a public https FRONTEND_URL origin, then
 * Railway's injected domain in production.
 */
export function publicFrontendOrigin() {
  const explicit = stripTrailingSlash(process.env.APP_PUBLIC_URL);
  if (explicit) return explicit;

  const fromFrontend = publicHttpsOriginFromFrontendUrl();
  if (fromFrontend) return fromFrontend;

  const railway = railwayPublicOrigin();
  if (process.env.NODE_ENV === "production" && railway) return railway;

  const first = CORS_ORIGINS[0] || PUBLIC_ORIGIN;
  if (process.env.NODE_ENV === "production" && /localhost|127\.0\.0\.1/.test(first)) {
    return railway || PUBLIC_ORIGIN;
  }
  return first;
}

for (const extra of [
  "http://127.0.0.1:43123",
  "http://localhost:43123",
  PUBLIC_ORIGIN,
  "https://www.relayedi.com",
  "https://invoiceocr.app",
  "https://www.invoiceocr.app",
  railwayPublicOrigin(),
]) {
  if (extra && !CORS_ORIGINS.includes(extra)) CORS_ORIGINS.push(extra);
}

export const FEATURES = {
  s3: Boolean(process.env.AWS_S3_BUCKET && process.env.AWS_ACCESS_KEY_ID),
  sentry: Boolean(process.env.SENTRY_DSN),
  stripe: Boolean(process.env.STRIPE_SECRET_KEY?.startsWith("sk_")),
};

export { REDIS_PREFIX, STRIPE_PRODUCT_NAME, MONTHLY_PRICE_CENTS, BIGQUERY_DATASET };
