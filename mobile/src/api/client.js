import * as SecureStore from "expo-secure-store";

const TOKEN_KEY = "invoice_ocr_token";
const REFRESH_KEY = "invoice_ocr_refresh";
const SESSION_KEY = "invoice_ocr_session";

export const API_BASE = process.env.EXPO_PUBLIC_API_BASE_URL || "http://127.0.0.1:3001";

export async function getToken() {
  return (await SecureStore.getItemAsync(TOKEN_KEY)) || "";
}

export async function setToken(token) {
  if (token) await SecureStore.setItemAsync(TOKEN_KEY, token);
  else await SecureStore.deleteItemAsync(TOKEN_KEY);
}

export async function setRefresh(token) {
  if (token) await SecureStore.setItemAsync(REFRESH_KEY, token);
  else await SecureStore.deleteItemAsync(REFRESH_KEY);
}

export async function getRefresh() {
  return (await SecureStore.getItemAsync(REFRESH_KEY)) || "";
}

export async function persistSession(session) {
  if (session) await SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(session));
  else await SecureStore.deleteItemAsync(SESSION_KEY);
}

export async function loadPersistedSession() {
  const raw = await SecureStore.getItemAsync(SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function clearSessionStorage() {
  await persistSession(null);
  await setToken("");
  await setRefresh("");
}

async function refreshAccessToken() {
  const refresh = await SecureStore.getItemAsync(REFRESH_KEY);
  if (!refresh) return false;
  const res = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ refresh_token: refresh }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return false;
  await setToken(data.token || data.access_token || "");
  if (data.refresh_token) await setRefresh(data.refresh_token);
  return Boolean(data.token || data.access_token);
}

async function request(path, { method = "GET", body, headers = {}, raw = false, _retry = false } = {}) {
  const token = await getToken();
  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers: {
      ...(body && !raw ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body == null ? undefined : raw ? body : JSON.stringify(body),
  });
  if (res.status === 401 && !_retry && !path.includes("/auth/login") && !path.includes("/auth/register")) {
    const ok = await refreshAccessToken();
    if (ok) return request(path, { method, body, headers, raw, _retry: true });
  }
  if (raw) return res;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || data.message || `Request failed (${res.status})`);
  return data;
}

export const api = {
  register: (body) => request("/api/v1/auth/register", { method: "POST", body }),
  login: (body) => request("/api/v1/auth/login", { method: "POST", body }),
  me: () => request("/api/v1/auth/me"),
  logout: (refresh_token) => request("/api/v1/auth/logout", { method: "POST", body: { refresh_token } }),
  selectStore: (store_id) => request("/api/v1/auth/select-store", { method: "POST", body: { store_id } }),
  stores: (orgId) => request(`/api/v1/orgs/${orgId}/stores`),
  invoices: (orgId, storeId) => request(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices?limit=100`),
  listInvoices: (orgId, storeId) => request(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices?limit=100`),
  invoice: (orgId, storeId, invoiceId) =>
    request(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}`),
  storeBilling: (storeId) => request(`/api/v1/stores/${storeId}/billing`),
  listKeys: (orgId) => request(`/api/v1/orgs/${orgId}/api-keys`),
  uploadBase64: (orgId, storeId, image, mediaType = "image/jpeg") =>
    request(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices`, {
      method: "POST",
      body: { image, media_type: mediaType },
    }),
  uploadMulti: (orgId, storeId, files, metadata = {}) =>
    request(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/multi-upload`, {
      method: "POST",
      body: {
        files: files.map((file, index) => ({
          base64: file.base64 || file.image,
          filename: file.filename || `invoice_page${index + 1}.jpg`,
          media_type: file.mediaType || file.media_type || "image/jpeg",
        })),
        invoice_metadata: metadata,
      },
    }),
  appendPages: (orgId, storeId, invoiceId, image, mediaType = "image/jpeg") =>
    request(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/pages`, {
      method: "POST",
      body: { image, media_type: mediaType },
    }),
  appendPageFiles: (orgId, storeId, invoiceId, files) =>
    request(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/pages`, {
      method: "POST",
      body: {
        files: files.map((file, index) => ({
          base64: file.base64 || file.image,
          filename: file.filename || `invoice_page${index + 1}.jpg`,
          media_type: file.mediaType || file.media_type || "image/jpeg",
        })),
      },
    }),
  updateInvoice: (orgId, storeId, invoiceId, body) =>
    request(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}`, { method: "PATCH", body }),
  patchItem: (orgId, storeId, invoiceId, itemId, body) =>
    request(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/items/${itemId}`, {
      method: "PATCH",
      body,
    }),
  correct: (orgId, storeId, invoiceId, itemId, upc) =>
    request(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/items/${itemId}/correct`, {
      method: "POST",
      body: { upc },
    }),
  barcodeCorrection: (orgId, invoiceId, itemId, upc) =>
    request(`/api/v1/orgs/${orgId}/invoices/${invoiceId}/items/${itemId}/barcode-correction`, {
      method: "POST",
      body: { upc },
    }),
  correctPricing: (orgId, storeId, invoiceId, itemId, body) =>
    request(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/items/${itemId}/correct-pricing`, {
      method: "POST",
      body,
    }),
  deleteInvoice: (orgId, storeId, invoiceId) =>
    request(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}`, { method: "DELETE" }),
  deleteInvoices: (orgId, invoiceIds) =>
    request(`/api/v1/orgs/${orgId}/invoices/bulk-delete`, { method: "POST", body: { invoice_ids: invoiceIds } }),
  rematchInvoice: (orgId, storeId, invoiceId) =>
    request(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/rematch`, { method: "POST" }),
  needsScan: (orgId, storeId) => request(`/api/v1/orgs/${orgId}/stores/${storeId}/needs-scan`),
  previewCatalogScan: (orgId, storeId, body) =>
    request(`/api/v1/orgs/${orgId}/stores/${storeId}/catalog-scans/preview`, { method: "POST", body }),
  confirmCatalogScan: (orgId, storeId, body) =>
    request(`/api/v1/orgs/${orgId}/stores/${storeId}/catalog-scans`, { method: "POST", body }),
  emailEdi: (orgId, storeId, invoiceId, email) =>
    request(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/email-edi`, {
      method: "POST",
      body: { email },
    }),
  exportCsv: async (orgId, storeId, invoiceId) => {
    const token = await getToken();
    const res = await fetch(
      `${API_BASE}/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/export/csv`,
      { headers: { authorization: `Bearer ${token}` } }
    );
    if (!res.ok) throw new Error("CSV export failed.");
    return res.text();
  },
  exportEdi: async (orgId, storeId, invoiceId) => {
    const token = await getToken();
    const res = await fetch(
      `${API_BASE}/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/export/edi`,
      { headers: { authorization: `Bearer ${token}` } }
    );
    if (!res.ok) throw new Error("EDI export failed.");
    return res.text();
  },
  exportAbc: async (orgId, storeId, invoiceId, vendorTag = "") => {
    const token = await getToken();
    const qs = vendorTag ? `?vendor=${encodeURIComponent(vendorTag)}` : "";
    const res = await fetch(
      `${API_BASE}/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/export/abc${qs}`,
      { headers: { authorization: `Bearer ${token}` } }
    );
    if (!res.ok) throw new Error("ABC export failed.");
    return res.text();
  },
};
