import { ForbiddenError } from "../utils/errors.js";
import { isOrgAdmin } from "../services/accessControl.js";

const MATRIX = {
  owner: ["*"],
  org_admin: [
    "org.read",
    "org.update",
    "members.read",
    "members.invite",
    "members.update",
    "stores.read",
    "stores.write",
    "invoices.read",
    "invoices.write",
    "catalog.scan",
    "analytics.read",
    "keys.read",
    "keys.write",
    "webhooks.read",
    "webhooks.write",
    "audit.read",
    "billing.read",
    "billing.write",
  ],
  admin: [
    "org.read",
    "org.update",
    "members.read",
    "members.invite",
    "members.update",
    "stores.read",
    "stores.write",
    "invoices.read",
    "invoices.write",
    "catalog.scan",
    "analytics.read",
    "keys.read",
    "keys.write",
    "webhooks.read",
    "webhooks.write",
    "audit.read",
    "billing.read",
    "billing.write",
  ],
  store_manager: ["org.read", "stores.read", "invoices.read", "invoices.write", "catalog.scan", "analytics.read"],
  user: ["org.read", "stores.read", "invoices.read", "invoices.write", "catalog.scan", "analytics.read"],
  accountant: ["org.read", "stores.read", "invoices.read", "analytics.read"],
  rep: ["org.read", "stores.read", "catalog.scan"],
};

const ROLE_ALIASES = {
  org_admin: ["owner", "admin", "org_admin"],
  admin: ["owner", "admin", "org_admin"],
  owner: ["owner"],
  store_manager: ["store_manager", "user"],
  user: ["store_manager", "user"],
  accountant: ["accountant"],
  rep: ["rep"],
};

export function can(role, permission) {
  const allowed = MATRIX[role] || [];
  return allowed.includes("*") || allowed.includes(permission);
}

export function requireRole(...roles) {
  const allowed = roles.flatMap((role) => ROLE_ALIASES[role] || [role]);
  return (req, _res, next) => {
    const role = req.membership?.role;
    if (!role || !allowed.includes(role)) {
      return next(new ForbiddenError("This action requires a higher organization role."));
    }
    next();
  };
}

export function checkRole(requiredRole) {
  return requireRole(requiredRole);
}

export function requirePermission(permission) {
  return (req, _res, next) => {
    if (req.authType === "api_key") {
      const perms = req.apiKey?.permissions || [];
      const list = Array.isArray(perms) ? perms : [];
      const map = {
        "invoices.read": "read_invoices",
        "invoices.write": "write_inventory",
        "catalog.scan": "write_inventory",
        "analytics.read": "read_analytics",
      };
      if (list.includes(map[permission]) || list.includes(permission) || list.includes("*")) {
        return next();
      }
      return next(new ForbiddenError("API key is missing that permission."));
    }
    if (!can(req.membership?.role, permission)) {
      return next(new ForbiddenError());
    }
    next();
  };
}

export function requireOrgAdmin(req, _res, next) {
  if (req.authType === "api_key") return next();
  if (!isOrgAdmin(req.membership?.role)) {
    return next(new ForbiddenError("Only the account owner can do that."));
  }
  next();
}
