export function canWriteInvoices(role) {
  return role !== "accountant" && role !== "rep";
}

export function canReadInvoices(role) {
  return role !== "rep";
}

export function canScanCatalog(role) {
  return ["owner", "admin", "org_admin", "store_manager", "user", "rep"].includes(role);
}
