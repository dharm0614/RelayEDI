import { query } from "../lib/db.js";
import { signAccessToken, verifyAccessToken } from "../utils/jwt.js";
import { verifySecret } from "../utils/crypto.js";
import { UnauthorizedError, ForbiddenError, PaymentRequiredError, NotFoundError } from "../utils/errors.js";
import { getCachedSubscription, setCachedSubscription } from "../services/cacheService.js";
import { userCanAccessStore } from "../services/accessControl.js";

export function signToken(user, org = null, role = "owner", store = null) {
  return signAccessToken({ user, org, role, store });
}

export function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    store_name: user.store_name,
    name: user.name || user.store_name,
    email_verified: user.email_verified || user.verified,
    verified: user.email_verified || user.verified,
    subscription_status: user.subscription_status,
  };
}

export async function requireAuth(req, _res, next) {
  try {
    const header = req.headers.authorization || "";
    if (header.startsWith("Bearer ioc_live_")) {
      const raw = header.slice(7);
      const keys = await query("SELECT * FROM api_keys WHERE revoked_at IS NULL");
      let matched = null;
      for (const row of keys.rows) {
        if (raw.startsWith(row.key_prefix) && (await verifySecret(raw, row.key_hash))) {
          matched = row;
          break;
        }
      }
      if (!matched) throw new UnauthorizedError("Invalid API key.");
      await query("UPDATE api_keys SET last_used = NOW() WHERE id = $1", [matched.id]);
      const org = (await query("SELECT * FROM organizations WHERE id = $1", [matched.organization_id])).rows[0];
      req.authType = "api_key";
      req.apiKey = matched;
      req.org = org;
      req.membership = { role: "admin", permissions: matched.permissions };
      req.user = { id: null, email: `apikey:${matched.id}` };
      return next();
    }

    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    if (!token) throw new UnauthorizedError();
    const payload = verifyAccessToken(token);
    const user = (await query("SELECT * FROM users WHERE id = $1", [payload.sub])).rows[0];
    if (!user) throw new UnauthorizedError("Account not found.");
    req.authType = "jwt";
    req.user = user;
    req.jwt = payload;
    if (payload.org_id) {
      const org = (await query("SELECT * FROM organizations WHERE id = $1", [payload.org_id])).rows[0];
      const membership = (
        await query("SELECT * FROM organization_members WHERE organization_id = $1 AND user_id = $2", [
          payload.org_id,
          user.id,
        ])
      ).rows[0];
      req.org = org;
      req.membership = membership;
    }
    if (payload.store_id) req.jwtStoreId = Number(payload.store_id);
    next();
  } catch (err) {
    next(err.status ? err : new UnauthorizedError("Session expired. Sign in again."));
  }
}

export function requireVerified(req, _res, next) {
  if (req.authType === "api_key") return next();
  if (!req.user?.email_verified && !req.user?.verified) {
    return next(new ForbiddenError("Verify your email before using Relay."));
  }
  next();
}

export async function checkOrgAccess(req, _res, next) {
  try {
    const orgId = Number(req.params.orgId || req.params.id || req.org?.id);
    if (!orgId) throw new NotFoundError("Organization not found.");
    if (req.authType === "api_key") {
      if (req.apiKey.organization_id !== orgId) throw new ForbiddenError();
      req.org = req.org || (await query("SELECT * FROM organizations WHERE id = $1", [orgId])).rows[0];
      if (!req.org) throw new NotFoundError("Organization not found.");
      return next();
    }
    if (req.org && req.org.id === orgId && req.membership) {
      return next();
    }
    const membership = (
      await query("SELECT * FROM organization_members WHERE organization_id = $1 AND user_id = $2", [
        orgId,
        req.user.id,
      ])
    ).rows[0];
    if (!membership) throw new ForbiddenError("You are not a member of this organization.");
    req.membership = membership;
    req.org = (await query("SELECT * FROM organizations WHERE id = $1", [orgId])).rows[0];
    if (!req.org) throw new NotFoundError("Organization not found.");
    next();
  } catch (err) {
    next(err);
  }
}

export const loadOrg = checkOrgAccess;

export async function requireActiveOrg(req, _res, next) {
  try {
    const cached = await getCachedSubscription(`org:${req.org.id}`);
    const status = cached || req.org.subscription_status;
    if (!cached) await setCachedSubscription(`org:${req.org.id}`, status);
    if (status !== "active") {
      throw new PaymentRequiredError("An active Relay subscription is required for this organization.");
    }
    next();
  } catch (err) {
    next(err);
  }
}

export async function checkStoreAccess(req, _res, next) {
  try {
    const storeId = Number(req.params.storeId || req.body?.store_id || req.jwtStoreId);
    if (!storeId) throw new NotFoundError("Store not found.");
    const result = await userCanAccessStore({
      userId: req.user?.id,
      storeId,
      membership: req.membership,
      authType: req.authType,
      apiOrgId: req.apiKey?.organization_id || req.org?.id,
    });
    if (!result.store) throw new NotFoundError("Store not found.");
    if (!result.ok) throw new ForbiddenError("You do not have access to this store.");
    req.store = result.store;
    if (result.membership) req.membership = result.membership;
    if (result.storeMember) req.storeMember = result.storeMember;
    req.org = (await query("SELECT * FROM organizations WHERE id = $1", [result.store.organization_id])).rows[0];
    if (!req.org) throw new NotFoundError("Organization not found.");
    next();
  } catch (err) {
    next(err);
  }
}

export const loadStoreById = checkStoreAccess;

export async function requireActiveStore(req, _res, next) {
  try {
    if (!req.store) throw new NotFoundError("Store not found.");
    const cached = await getCachedSubscription(`store:${req.store.id}`);
    const status = cached || req.store.subscription_status || "none";
    if (!cached) await setCachedSubscription(`store:${req.store.id}`, status);
    if (status !== "active") {
      throw new PaymentRequiredError("Activate Relay for this store before uploading invoices.");
    }
    next();
  } catch (err) {
    next(err);
  }
}

export const requireActiveSubscription = requireActiveStore;
