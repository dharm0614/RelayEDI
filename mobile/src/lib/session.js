export function buildSession(data = {}, extras = {}) {
  const stores = data.stores || extras.stores || [];
  const org = data.organization || data.org || extras.org || null;
  const token = data.token || data.access_token || extras.token || null;
  const storeId = extras.storeId || data.store_id;
  const picked =
    (storeId && stores.find((s) => String(s.id) === String(storeId))) || extras.store || null;
  const user = { ...(extras.user || {}), ...(data.user || {}) };
  if (user.name && !user.full_name) user.full_name = user.name;
  return {
    user,
    org,
    stores,
    store: picked ? { ...picked, org_id: picked.org_id || picked.organization_id || org?.id } : undefined,
    role: data.role || extras.role || null,
    token,
    refresh_token: data.refresh_token || extras.refresh_token || "",
  };
}
