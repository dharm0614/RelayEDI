import { query } from "../lib/db.js";
import { trackEvent as trackLegacy } from "./analyticsService.js";

export async function trackEvent(eventType, { organizationId, storeId, userId, metadata = {} } = {}) {
  await query(
    `INSERT INTO analytics_events (event_name, event_type, organization_id, store_id, user_id, properties)
     VALUES ($1, $1, $2, $3, $4, $5::jsonb)`,
    [eventType, organizationId || null, storeId || null, userId || null, JSON.stringify(metadata)]
  );
  try {
    await trackLegacy(eventType, {
      userId,
      storeName: metadata.store_name,
      properties: { ...metadata, organization_id: organizationId, store_id: storeId },
    });
  } catch {
    /* local row already written */
  }
}

export async function orgSummary(orgId) {
  const { rows } = await query(
    `SELECT
        COUNT(*) FILTER (WHERE event_type = 'invoice_uploaded' AND created_at >= date_trunc('month', NOW()))::int AS invoices_this_month,
        COUNT(*) FILTER (WHERE event_type = 'invoice_uploaded')::int AS invoices_total,
        COUNT(*) FILTER (WHERE event_type = 'csv_exported')::int AS csv_exported,
        COUNT(*) FILTER (WHERE event_type = 'upc_matched')::int AS upc_matched
     FROM analytics_events
     WHERE organization_id = $1`,
    [orgId]
  );
  const match = await query(
    `SELECT
        COUNT(*)::int AS items,
        COUNT(*) FILTER (WHERE matched_upc IS NOT NULL)::int AS matched
     FROM invoice_items ii
     JOIN invoices i ON i.id = ii.invoice_id
     JOIN stores s ON s.id = i.store_id
     WHERE s.organization_id = $1`,
    [orgId]
  );
  const items = match.rows[0];
  return {
    ...rows[0],
    invoices_processed: rows[0].invoices_total,
    exports: rows[0].csv_exported,
    invoice_revenue: 0,
    upc_match_rate: items.items ? items.matched / items.items : 0,
  };
}
