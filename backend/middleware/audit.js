import { query } from "../lib/db.js";

export async function writeAudit({ orgId, userId, action, resourceId, metadata = {} }) {
  await query(
    `INSERT INTO audit_logs (organization_id, user_id, action, resource_id, metadata)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [orgId || null, userId || null, action, resourceId ? String(resourceId) : null, JSON.stringify(metadata)]
  );
}

export function audit(action) {
  return async (req, res, next) => {
    const original = res.json.bind(res);
    res.json = (body) => {
      if (res.statusCode < 400) {
        writeAudit({
          orgId: req.org?.id,
          userId: req.user?.id,
          action,
          resourceId: req.params.id || req.params.storeId || body?.id,
          metadata: { method: req.method, path: req.originalUrl },
        }).catch((err) => console.warn("audit failed", err.message));
      }
      return original(body);
    };
    next();
  };
}
