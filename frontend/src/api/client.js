import axios from "axios";
import { friendlyProcessingError } from "../lib/processingError.js";

const TOKEN_KEY = "invoice_ocr_token";
const REFRESH_KEY = "invoice_ocr_refresh";
const ORG_KEY = "invoice_ocr_org";
const PRODUCTION_API = "https://invoice-ocr-production-d13b.up.railway.app";

function apiBase() {
  const configured = import.meta.env.VITE_API_URL || import.meta.env.VITE_API_BASE_URL || "";
  if (import.meta.env.DEV) return "";
  if (typeof window !== "undefined") {
    const host = window.location.hostname || "";
    if (/\.up\.railway\.app$/i.test(host) || /(^|\.)relayedi\.com$/i.test(host) || /(^|\.)invoiceocr\.app$/i.test(host)) {
      return "";
    }
  }
  return configured || PRODUCTION_API;
}

export const client = axios.create({
  baseURL: apiBase(),
});

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || "";
}
export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}
export function getRefresh() {
  return localStorage.getItem(REFRESH_KEY) || "";
}
export function setRefresh(token) {
  if (token) localStorage.setItem(REFRESH_KEY, token);
  else localStorage.removeItem(REFRESH_KEY);
}
export function getOrgId() {
  return localStorage.getItem(ORG_KEY);
}
export function setOrgId(id) {
  if (id) localStorage.setItem(ORG_KEY, String(id));
  else localStorage.removeItem(ORG_KEY);
}

let refreshInFlight = null;

async function refreshAccessToken() {
  const refresh_token = getRefresh();
  if (!refresh_token) return false;
  if (!refreshInFlight) {
    refreshInFlight = axios
      .post(`${apiBase()}/api/v1/auth/refresh`, { refresh_token })
      .then((r) => {
        const data = r.data || {};
        const token = data.token || data.access_token;
        if (token) setToken(token);
        if (data.refresh_token) setRefresh(data.refresh_token);
        return Boolean(token);
      })
      .finally(() => {
        refreshInFlight = null;
      });
  }
  try {
    return await refreshInFlight;
  } catch {
    return false;
  }
}

client.interceptors.request.use((config) => {
  const token = getToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  if (typeof FormData !== "undefined" && config.data instanceof FormData) {
    if (config.headers?.delete) config.headers.delete("Content-Type");
    else delete config.headers["Content-Type"];
  }
  return config;
});

client.interceptors.response.use(
  (response) => response,
  async (err) => {
    const original = err.config;
    const status = err.response?.status;
    const url = String(original?.url || "");
    if (
      status === 401 &&
      original &&
      !original._retry &&
      !/\/auth\/(login|register|refresh|verify-email)/.test(url)
    ) {
      original._retry = true;
      const ok = await refreshAccessToken();
      if (ok) {
        original.headers = original.headers || {};
        original.headers.Authorization = `Bearer ${getToken()}`;
        return client(original);
      }
    }
    const raw =
      err.response?.data?.error ||
      err.response?.data?.message ||
      (err.code === "ECONNABORTED" || /timeout of \d+ms exceeded/i.test(err.message || "")
        ? "Those pages are still being read."
        : status === 405
        ? "Sign-in did not reach the Relay API. Refresh and try again."
        : /Unexpected end of form/i.test(err.message || "")
          ? "The photo did not finish uploading. Try again, one file at a time."
          : err.message);
    const message = friendlyProcessingError(raw);
    const error = new Error(message);
    error.status = err.response?.status;
    error.data = err.response?.data;
    return Promise.reject(error);
  }
);

export const endpoints = {
  register: (body) => client.post("/api/v1/auth/register", body).then((r) => r.data),
  login: (body) => client.post("/api/v1/auth/login", body).then((r) => r.data),
  verify: (token) => client.post("/api/v1/auth/verify-email", { token }).then((r) => r.data),
  refresh: (refresh_token) => client.post("/api/v1/auth/refresh", { refresh_token }).then((r) => r.data),
  logout: (refresh_token) => client.post("/api/v1/auth/logout", { refresh_token }).then((r) => r.data),
  me: () => client.get("/api/v1/auth/me").then((r) => r.data),
  invitePreview: (token) => client.get(`/api/v1/auth/invites/${encodeURIComponent(token)}`).then((r) => r.data),
  acceptInvite: (token, body) =>
    client.post(`/api/v1/auth/invites/${encodeURIComponent(token)}/accept`, body).then((r) => r.data),
  selectStore: (store_id) => client.post("/api/v1/auth/select-store", { store_id }).then((r) => r.data),
  stripeConfig: () => client.get("/api/stripe/config").then((r) => r.data),

  orgs: () => client.get("/api/v1/orgs").then((r) => r.data),
  createOrg: (body) => client.post("/api/v1/orgs", body).then((r) => r.data),
  org: (id) => client.get(`/api/v1/orgs/${id}`).then((r) => r.data),
  updateOrg: (id, body) => client.patch(`/api/v1/orgs/${id}`, body).then((r) => r.data),
  members: (id) => client.get(`/api/v1/orgs/${id}/members`).then((r) => r.data),
  invite: (id, body) => client.post(`/api/v1/orgs/${id}/invites`, body).then((r) => r.data),
  invites: (id) => client.get(`/api/v1/orgs/${id}/invites`).then((r) => r.data),
  revokeInvite: (id, inviteId) => client.delete(`/api/v1/orgs/${id}/invites/${inviteId}`).then((r) => r.data),
  updateMember: (id, userId, body) => client.patch(`/api/v1/orgs/${id}/members/${userId}`, body).then((r) => r.data),
  removeMember: (id, userId) => client.delete(`/api/v1/orgs/${id}/members/${userId}`).then((r) => r.data),
  billing: (id) => client.get(`/api/v1/orgs/${id}/billing`).then((r) => r.data),
  subscribe: (id) => client.post(`/api/v1/orgs/${id}/billing/subscribe`).then((r) => r.data),
  demoActivate: (id) => client.post(`/api/v1/orgs/${id}/billing/demo-activate`, { force: true }).then((r) => r.data),
  portal: (id) => client.post(`/api/v1/orgs/${id}/billing/portal`).then((r) => r.data),
  storeBilling: (storeId) => client.get(`/api/v1/stores/${storeId}/billing`).then((r) => r.data),
  storeSubscribe: (storeId) => client.post(`/api/v1/stores/${storeId}/subscribe`).then((r) => r.data),
  storeDemoActivate: (storeId) =>
    client.post(`/api/v1/stores/${storeId}/billing/demo-activate`, { force: true }).then((r) => r.data),
  storePortal: (storeId) => client.post(`/api/v1/stores/${storeId}/billing/portal`).then((r) => r.data),

  stores: (id) => client.get(`/api/v1/orgs/${id}/stores`).then((r) => r.data),
  createStore: (id, body) => client.post(`/api/v1/orgs/${id}/stores`, body).then((r) => r.data),
  updateStore: (orgId, storeId, body) =>
    client.patch(`/api/v1/orgs/${orgId}/stores/${storeId}`, body).then((r) => r.data),
  deactivateStore: (orgId, storeId) => client.delete(`/api/v1/orgs/${orgId}/stores/${storeId}`).then((r) => r.data),
  storeConfig: (orgId, storeId) => client.get(`/api/v1/orgs/${orgId}/stores/${storeId}/config`).then((r) => r.data),
  storePos: (storeId) => client.get(`/api/v1/stores/${storeId}/pos`).then((r) => r.data),
  saveStorePos: (storeId, body) => client.put(`/api/v1/stores/${storeId}/pos`, body).then((r) => r.data),
  testStorePos: (storeId) => client.post(`/api/v1/stores/${storeId}/pos/test`).then((r) => r.data),

  orgInvoices: (id) => client.get(`/api/v1/orgs/${id}/invoices`, { params: { limit: 500 } }).then((r) => r.data),
  storeInvoices: (orgId, storeId, params) =>
    client.get(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices`, { params }).then((r) => r.data),
  invoice: (orgId, storeId, invoiceId) =>
    client.get(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}`).then((r) => r.data),
  updateInvoice: (orgId, storeId, invoiceId, body) =>
    client.patch(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}`, body).then((r) => r.data),
  patchItem: (orgId, storeId, invoiceId, itemId, body) =>
    client
      .patch(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/items/${itemId}`, body)
      .then((r) => r.data),
  correctItem: (orgId, storeId, invoiceId, itemId, body) =>
    client
      .post(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/items/${itemId}/correct`, body)
      .then((r) => r.data),
  barcodeCorrection: (orgId, invoiceId, itemId, body) =>
    client
      .post(`/api/v1/orgs/${orgId}/invoices/${invoiceId}/items/${itemId}/barcode-correction`, body)
      .then((r) => r.data),
  fillGaps: (orgId, storeId, invoiceId, body = { wait: false }) =>
    client
      .post(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/fill-gaps`, body, { timeout: 180000 })
      .then((r) => r.data),
  reprocessInvoice: (orgId, storeId, invoiceId, files = []) => {
    const body = new FormData();
    for (const file of files) body.append("invoices", file, file.name || "invoice.jpg");
    return client
      .post(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/reprocess`, body, {
        baseURL: uploadApiBase(),
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        timeout: 120000,
      })
      .then((r) => r.data);
  },
  correctPricing: (orgId, storeId, invoiceId, itemId, body) =>
    client
      .post(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/items/${itemId}/correct-pricing`, body)
      .then((r) => r.data),
  deleteInvoice: (orgId, storeId, invoiceId) =>
    client.delete(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}`).then((r) => r.data),
  deleteInvoices: (orgId, invoiceIds) =>
    client.post(`/api/v1/orgs/${orgId}/invoices/bulk-delete`, { invoice_ids: invoiceIds }).then((r) => r.data),
  emailCsv: (orgId, storeId, invoiceId, email) =>
    client
      .post(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/email-edi`, { email })
      .then((r) => r.data),
  emailEdi: (orgId, storeId, invoiceId, email) =>
    client
      .post(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/email-edi`, { email })
      .then((r) => r.data),
  syncPos: (orgId, storeId, invoiceId) =>
    client.post(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/sync-to-pos`).then((r) => r.data),

  summary: (id) => client.get(`/api/v1/orgs/${id}/analytics/summary`).then((r) => r.data),
  invoiceSeries: (id) => client.get(`/api/v1/orgs/${id}/analytics/invoices`).then((r) => r.data),
  storeAnalytics: (id) => client.get(`/api/v1/orgs/${id}/analytics/stores`).then((r) => r.data),
  suppliers: (id) => client.get(`/api/v1/orgs/${id}/analytics/suppliers`).then((r) => r.data),
  upcCorrections: (id) => client.get(`/api/v1/orgs/${id}/analytics/upc-corrections`).then((r) => r.data),
  audit: (id) => client.get(`/api/v1/orgs/${id}/audit-logs`).then((r) => r.data),

  keys: (id) => client.get(`/api/v1/orgs/${id}/api-keys`).then((r) => r.data),
  createKey: (id, body) => client.post(`/api/v1/orgs/${id}/api-keys`, body).then((r) => r.data),
  revokeKey: (id, keyId) => client.delete(`/api/v1/orgs/${id}/api-keys/${keyId}`).then((r) => r.data),
  webhooks: (id) => client.get(`/api/v1/orgs/${id}/webhooks`).then((r) => r.data),
  createWebhook: (id, body) => client.post(`/api/v1/orgs/${id}/webhooks`, body).then((r) => r.data),
  updateWebhook: (id, hookId, body) => client.patch(`/api/v1/orgs/${id}/webhooks/${hookId}`, body).then((r) => r.data),
  deleteWebhook: (id, hookId) => client.delete(`/api/v1/orgs/${id}/webhooks/${hookId}`).then((r) => r.data),
  testWebhook: (body) => client.post("/api/v1/webhooks/test", body).then((r) => r.data),
  upcSearch: (params) => client.get("/api/v1/upc-database", { params }).then((r) => r.data),
  goUpcUsage: () => client.get("/api/v1/upc/go-upc/usage").then((r) => r.data),
  rematchInvoice: (orgId, storeId, invoiceId) =>
    client.post(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/rematch`).then((r) => r.data),
  importSupplierCatalog: (orgId, body) =>
    client.post(`/api/v1/orgs/${orgId}/catalog/import`, body).then((r) => r.data),
  importDistributorFile: (distributorId, file, extra = {}) => {
    const body = new FormData();
    body.append("file", file);
    if (extra.distributor_name) body.append("distributor_name", extra.distributor_name);
    if (extra.region) body.append("region", extra.region);
    if (extra.rematch != null) body.append("rematch", String(extra.rematch));
    return client.post(`/api/v1/admin/distributors/${encodeURIComponent(distributorId)}/catalog/import`, body).then((r) => r.data);
  },
  distributors: () => client.get("/api/v1/admin/distributors").then((r) => r.data),
  needsScan: (orgId, storeId) =>
    client.get(`/api/v1/orgs/${orgId}/stores/${storeId}/needs-scan`).then((r) => r.data),
  previewCatalogScan: (orgId, storeId, body) =>
    client.post(`/api/v1/orgs/${orgId}/stores/${storeId}/catalog-scans/preview`, body).then((r) => r.data),
  confirmCatalogScan: (orgId, storeId, body) =>
    client.post(`/api/v1/orgs/${orgId}/stores/${storeId}/catalog-scans`, body).then((r) => r.data),
  gapReport: (orgId, params) =>
    client.get(`/api/v1/orgs/${orgId}/admin/gaps`, { params }).then((r) => r.data),
  exportGapsCsv: async (orgId, params = {}) => {
    const qs = new URLSearchParams(params).toString();
    const res = await client.get(`/api/v1/orgs/${orgId}/admin/gaps/export${qs ? `?${qs}` : ""}`, {
      responseType: "blob",
    });
    return res.data;
  },
  assignGapGtin: (orgId, body) => client.post(`/api/v1/orgs/${orgId}/admin/gaps/assign`, body).then((r) => r.data),
  gtinReview: (orgId, params) =>
    client.get(`/api/v1/orgs/${orgId}/admin/gtin-review`, { params }).then((r) => r.data),
  reviewGtin: (orgId, id, body) =>
    client.post(`/api/v1/orgs/${orgId}/admin/gtin-review/${id}`, body).then((r) => r.data),
  catalogConflicts: (orgId) => client.get(`/api/v1/orgs/${orgId}/admin/catalog-conflicts`).then((r) => r.data),
  resolveCatalogConflict: (orgId, id, body) =>
    client.post(`/api/v1/orgs/${orgId}/admin/catalog-conflicts/${id}`, body).then((r) => r.data),
  catalogQuality: (orgId, params) => client.get(`/api/v1/orgs/${orgId}/catalog/quality`, { params }).then((r) => r.data),
  catalogHealth: (orgId) => client.get(`/api/v1/orgs/${orgId}/catalog/health`).then((r) => r.data),
  catalogValidationFailures: (orgId, params) =>
    client.get(`/api/v1/orgs/${orgId}/catalog/validation-failures`, { params }).then((r) => r.data),
  matchingFramework: () => client.get("/api/v1/matching/framework").then((r) => r.data),
  categories: () => client.get("/api/v1/categories").then((r) => r.data),
  matching: (orgId, params) => client.get(`/api/v1/orgs/${orgId}/matching`, { params }).then((r) => r.data),
  saveMatching: (orgId, body) => client.patch(`/api/v1/orgs/${orgId}/matching`, body).then((r) => r.data),
  matchingSuppliers: (orgId, params) => client.get(`/api/v1/orgs/${orgId}/suppliers`, { params }).then((r) => r.data),
  setSupplierEnabled: (orgId, supplierId, enabled) =>
    client.patch(`/api/v1/orgs/${orgId}/suppliers/${supplierId}`, { enabled }).then((r) => r.data),
  aliasRules: (orgId, params) => client.get(`/api/v1/orgs/${orgId}/alias-rules`, { params }).then((r) => r.data),
  createAliasRule: (orgId, body) => client.post(`/api/v1/orgs/${orgId}/alias-rules`, body).then((r) => r.data),
  updateAliasRule: (orgId, id, body) => client.patch(`/api/v1/orgs/${orgId}/alias-rules/${id}`, body).then((r) => r.data),
  deleteAliasRule: (orgId, id) => client.delete(`/api/v1/orgs/${orgId}/alias-rules/${id}`).then((r) => r.data),
  sizeConversions: (orgId, params) =>
    client.get(`/api/v1/orgs/${orgId}/size-conversions`, { params }).then((r) => r.data),
  createSizeConversion: (orgId, body) =>
    client.post(`/api/v1/orgs/${orgId}/size-conversions`, body).then((r) => r.data),
  deleteSizeConversion: (orgId, id) =>
    client.delete(`/api/v1/orgs/${orgId}/size-conversions/${id}`).then((r) => r.data),
  auditQuality: (orgId, params) =>
    client.get(`/api/v1/orgs/${orgId}/audit-quality`, { params }).then((r) => r.data),
  detectSupplier: (name) => client.get("/api/v1/suppliers/detect", { params: { name } }).then((r) => r.data),
  outreachTemplates: (orgId, params) =>
    client.get(`/api/v1/orgs/${orgId}/outreach-templates`, { params }).then((r) => r.data),
};

export function uploadApiBase() {
  if (typeof window !== "undefined" && /\.up\.railway\.app$/i.test(window.location.hostname)) {
    return "";
  }
  return (
    import.meta.env.VITE_API_URL ||
    import.meta.env.VITE_API_BASE_URL ||
    (import.meta.env.DEV ? "http://127.0.0.1:3001" : PRODUCTION_API)
  );
}

export function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      resolve(result.replace(/^data:[^;]+;base64,/, ""));
    };
    reader.onerror = () => reject(new Error("Could not read that file."));
    reader.readAsDataURL(file);
  });
}

export async function uploadInvoice(orgId, storeId, file) {
  const data = await uploadMultiInvoice(orgId, storeId, [file]);
  return data;
}

export async function uploadMultiInvoice(orgId, storeId, files, metadata = {}) {
  const body = new FormData();
  for (const file of files) {
    body.append("invoices", file, file.name || "invoice.jpg");
  }
  const meta = {
    supplier_name: metadata.supplier_name || undefined,
    invoice_number: metadata.invoice_number || undefined,
    invoice_date: metadata.invoice_date || undefined,
    category: metadata.category || undefined,
    region: metadata.region || undefined,
  };
  if (meta.supplier_name || meta.invoice_number || meta.invoice_date || meta.category || meta.region) {
    body.append("invoice_metadata", JSON.stringify(meta));
  }
  const { data } = await client.post(
    `/api/v1/orgs/${orgId}/stores/${storeId}/invoices/multi-upload`,
    body,
    {
      baseURL: uploadApiBase(),
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      timeout: 120000,
      validateStatus: (status) => status >= 200 && status < 300,
    }
  );
  return data;
}

export async function appendInvoiceFiles(orgId, storeId, invoiceId, files) {
  const body = new FormData();
  for (const file of files) {
    body.append("invoices", file, file.name || "invoice.jpg");
  }
  const { data } = await client.post(
    `/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/pages`,
    body,
    {
      baseURL: uploadApiBase(),
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      timeout: 120000,
    }
  );
  return data;
}

export async function uploadInvoices(orgId, storeId, files) {
  const data = await uploadMultiInvoice(orgId, storeId, files);
  return { status: "ok", invoices: [data.invoice || data], errors: [] };
}

export function downloadCsvText(csv, filename) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export async function downloadCsv(orgId, storeId, invoiceId) {
  const response = await client.get(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/export/csv`, {
    responseType: "blob",
  });
  const url = URL.createObjectURL(response.data);
  const link = document.createElement("a");
  link.href = url;
  link.download = `invoice-${invoiceId}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export async function downloadEdi(orgId, storeId, invoiceId, filename) {
  const response = await client.get(`/api/v1/orgs/${orgId}/stores/${storeId}/invoices/${invoiceId}/export/abc`, {
    responseType: "blob",
  });
  const url = URL.createObjectURL(response.data);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename || `invoice-${invoiceId}.abc`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
