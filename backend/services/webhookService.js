import { query } from "../lib/db.js";
import { webhookSignature, randomToken } from "../utils/crypto.js";

export async function enqueueWebhook(organizationId, event, payload) {
  const hooks = await query(
    `SELECT * FROM webhooks WHERE organization_id = $1 AND active = TRUE AND $2 = ANY(events)`,
    [organizationId, event]
  );
  for (const hook of hooks.rows) {
    await query(
      `INSERT INTO webhook_deliveries (webhook_id, event, payload, status)
       VALUES ($1, $2, $3::jsonb, 'pending')`,
      [hook.id, event, JSON.stringify(payload)]
    );
  }
}

export async function deliverPending(limit = 10) {
  const { rows } = await query(
    `SELECT d.*, w.url, w.secret
     FROM webhook_deliveries d
     JOIN webhooks w ON w.id = d.webhook_id
     WHERE d.status IN ('pending', 'failed') AND d.attempts < 8
     ORDER BY d.id ASC
     LIMIT $1`,
    [limit]
  );
  for (const row of rows) {
    const body = JSON.stringify({
      id: `evt_${row.id}`,
      event: row.event,
      created: row.created_at,
      data: row.payload,
    });
    const signature = webhookSignature(row.secret, body);
    try {
      const response = await fetch(row.url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-invoiceocr-signature": signature,
        },
        body,
        signal: AbortSignal.timeout(8000),
      });
      await query(
        `UPDATE webhook_deliveries SET status = $1, attempts = attempts + 1, last_error = $2 WHERE id = $3`,
        [response.ok ? "delivered" : "failed", response.ok ? null : `HTTP ${response.status}`, row.id]
      );
    } catch (err) {
      await query(
        `UPDATE webhook_deliveries SET status = 'failed', attempts = attempts + 1, last_error = $1 WHERE id = $2`,
        [err.message, row.id]
      );
    }
  }
}

export function newWebhookSecret() {
  return `whsec_${randomToken(18)}`;
}

export function startWebhookWorker() {
  const timer = setInterval(() => deliverPending().catch((err) => console.warn(err.message)), 4000);
  timer.unref?.();
}
