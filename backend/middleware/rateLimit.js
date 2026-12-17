import rateLimit, { ipKeyGenerator } from "express-rate-limit";

function isHealthPath(req) {
  const path = String(req.path || req.originalUrl || "");
  return /\/health$|\/ready$|\/version$/.test(path);
}

export function skipIpRateLimit(req) {
  return req.method === "GET" || req.method === "HEAD" || isHealthPath(req);
}

// One global cap. GET polling (invoice status) is not counted so a single
// upload cannot trip the limiter. Writes stay bounded for abuse.
export const ipLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  skip: skipIpRateLimit,
  message: { status: "error", error: "Too many requests from this IP." },
});

export const apiKeyLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.apiKey?.id || ipKeyGenerator(req.ip),
  message: { status: "error", error: "API key rate limit exceeded." },
});
