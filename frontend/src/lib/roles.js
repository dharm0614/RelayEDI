export const ORG_ADMIN_ROLES = ["owner", "admin", "org_admin"];

export function isOrgAdmin(role) {
  return ORG_ADMIN_ROLES.includes(role);
}

export function isStoreManager(role) {
  return !isOrgAdmin(role);
}

export function canWriteInvoices(role) {
  return role !== "accountant" && role !== "rep";
}

export function canReadInvoices(role) {
  return role !== "rep";
}

export function canScanCatalog(role) {
  return ["owner", "admin", "org_admin", "store_manager", "user", "rep"].includes(role);
}

export function postLoginPath(session = {}) {
  const stores = session.stores || [];
  if (session.needs_store_picker) return "/select-store";
  if (isStoreManager(session.role)) {
    const storeId = session.store_id || stores[0]?.id;
    return storeId ? `/app/stores/${storeId}` : "/app";
  }
  const unpaid = stores.find((s) => s.subscription_status !== "active");
  if (unpaid) return `/stores/${unpaid.id}/billing`;
  return "/app/stores";
}
