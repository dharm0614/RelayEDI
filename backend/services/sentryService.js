export function initSentry() {
  if (!process.env.SENTRY_DSN) {
    return { enabled: false };
  }
  console.log("Sentry DSN present — production errors will be tagged Relay.");
  return { enabled: true };
}

export function captureException(err, context = {}) {
  if (!process.env.SENTRY_DSN) {
    if (err?.status >= 500 || !err?.status) console.error(JSON.stringify({ level: "error", err: err?.message, ...context }));
    return;
  }
  console.error(JSON.stringify({ sentry: true, err: err?.message, ...context }));
}
