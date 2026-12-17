import { query } from "../lib/db.js";
import { trackEvent } from "../services/auditAnalytics.js";

export async function flushAnalyticsBatch(limit = 50) {
  const { rows } = await query(
    `SELECT * FROM analytics_events ORDER BY created_at DESC LIMIT $1`,
    [limit]
  );
  return { flushed: rows.length, events: rows };
}

export { trackEvent };
