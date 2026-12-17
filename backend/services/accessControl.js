import crypto from "crypto";
import { query } from "../lib/db.js";
import { MONTHLY_PRICE_CENTS } from "../lib/config.js";

export const ORG_ADMIN_ROLES = ["owner", "admin", "org_admin"];
export const STORE_SCOPED_ROLES = ["store_manager", "user", "accountant", "rep"];
export const INVITE_ROLES = ["admin", "store_manager", "accountant", "user", "rep"];

export function isOrgAdmin(role) {
  return ORG_ADMIN_ROLES.includes(role);
}

export function isStoreScoped(role) {
  return !isOrgAdmin(role);
}

export function accountType(role) {
  return isOrgAdmin(role) ? "distributor" : "store_manager";
}

export function hashInviteToken(raw) {
  return crypto.createHash("sha256").update(String(raw || "")).digest("hex");
}

const STORE_COLUMNS = `s.id, s.organization_id, s.name, s.address, s.phone, s.pos_system, s.active,
  s.subscription_status, s.stripe_subscription_id, s.current_period_end, s.created_at,
  (SELECT COUNT(*) FROM invoices i WHERE i.store_id = s.id)::int AS invoice_count`;

export async function listAccessibleStores(userId, orgId, role) {
  if (!orgId) return [];
  if (isOrgAdmin(role)) {
    return (
      await query(
        `SELECT ${STORE_COLUMNS}
         FROM stores s WHERE s.organization_id = $1 ORDER BY s.created_at`,
        [orgId]
      )
    ).rows;
  }
  if (!userId) return [];
  return (
    await query(
      `SELECT ${STORE_COLUMNS}, sm.role AS store_role
       FROM store_members sm
       JOIN stores s ON s.id = sm.store_id
       WHERE sm.user_id = $1 AND s.organization_id = $2
       ORDER BY s.created_at`,
      [userId, orgId]
    )
  ).rows;
}

export async function accessibleStoreIds(userId, orgId, role) {
  if (isOrgAdmin(role)) return null;
  const stores = await listAccessibleStores(userId, orgId, role);
  return stores.map((row) => row.id);
}

export async function userCanAccessStore({ userId, storeId, membership, authType, apiOrgId }) {
  const store = (await query("SELECT * FROM stores WHERE id = $1", [storeId])).rows[0];
  if (!store) return { ok: false, store: null, reason: "not_found" };

  if (authType === "api_key") {
    if (Number(apiOrgId) !== Number(store.organization_id)) {
      return { ok: false, store, reason: "forbidden" };
    }
    return { ok: true, store };
  }

  if (!userId) return { ok: false, store, reason: "unauthorized" };

  let orgMember = membership;
  if (!orgMember || Number(orgMember.organization_id) !== Number(store.organization_id)) {
    orgMember = (
      await query("SELECT * FROM organization_members WHERE organization_id = $1 AND user_id = $2", [
        store.organization_id,
        userId,
      ])
    ).rows[0];
  }
  if (!orgMember) return { ok: false, store, reason: "forbidden" };
  if (isOrgAdmin(orgMember.role)) return { ok: true, store, membership: orgMember };

  const storeMember = (
    await query("SELECT * FROM store_members WHERE store_id = $1 AND user_id = $2", [storeId, userId])
  ).rows[0];
  if (!storeMember) return { ok: false, store, membership: orgMember, reason: "forbidden" };
  return { ok: true, store, membership: orgMember, storeMember };
}

export async function calculateMonthlyBill(organizationId) {
  const store_count = (
    await query("SELECT COUNT(*)::int AS c FROM stores WHERE organization_id = $1 AND active = TRUE", [
      organizationId,
    ])
  ).rows[0].c;
  const monthly_bill_cents = store_count * MONTHLY_PRICE_CENTS;
  const dollars = monthly_bill_cents / 100;
  return {
    store_count,
    monthly_price_cents: MONTHLY_PRICE_CENTS,
    monthly_bill_cents,
    message: `You have ${store_count} store${store_count === 1 ? "" : "s"} = $${dollars}/mo`,
  };
}

export function billingMessage(storeCount) {
  const count = Number(storeCount) || 0;
  const dollars = (count * MONTHLY_PRICE_CENTS) / 100;
  return `You have ${count} store${count === 1 ? "" : "s"} = $${dollars}/mo`;
}
