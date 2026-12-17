const API_BASE = import.meta.env.VITE_API_URL || import.meta.env.VITE_API_BASE_URL || "";
const TOKEN_KEY = "invoice_ocr_token";

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || "";
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

async function readError(response) {
  try {
    const data = await response.json();
    return data.error || data.detail || response.statusText;
  } catch {
    return response.statusText;
  }
}

export async function api(path, { method = "GET", body, form, auth = true } = {}) {
  const headers = {};
  if (auth && getToken()) headers.Authorization = `Bearer ${getToken()}`;
  if (body && !form) headers["Content-Type"] = "application/json";

  const response = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    body: form ? body : body ? JSON.stringify(body) : undefined,
  });

  if (!response.ok) {
    const error = new Error(await readError(response));
    error.status = response.status;
    throw error;
  }
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("text/csv")) {
    return response.blob();
  }
  return response.json();
}

export const register = (payload) => api("/api/auth/register", { method: "POST", body: payload, auth: false });
export const login = (payload) => api("/api/auth/login", { method: "POST", body: payload, auth: false });
export const verifyEmail = (token) => api("/api/auth/verify", { method: "POST", body: { token }, auth: false });
export const fetchMe = () => api("/api/auth/me");
export const fetchStripeConfig = () => api("/api/stripe/config", { auth: false });
export const createSubscription = () => api("/api/stripe/create-subscription", { method: "POST" });
export const demoActivate = () => api("/api/stripe/demo-activate", { method: "POST" });

export async function uploadInvoice(file) {
  const body = new FormData();
  body.append("invoice", file);
  return api("/api/upload-invoice", { method: "POST", body, form: true });
}

export const listInvoices = () => api("/api/invoices");
export const getInvoice = (id) => api(`/api/invoices/${id}`);
export const updateInvoiceItem = (id, payload) =>
  api(`/api/invoices/${id}/items`, { method: "PATCH", body: payload });
export const downloadCsv = (invoiceId) => api(`/api/download-csv/${invoiceId}`, { method: "POST" });
export const emailEdi = (invoiceId, email) =>
  api(`/api/email-edi/${invoiceId}`, { method: "POST", body: { email } });
export const emailCsv = emailEdi;

export function saveBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function buildModisoftCsv(items, supplier = "") {
  return items
    .map((item) => {
      const quantity = Number(item.quantity) || 0;
      const unit = Number(item.unit_price) || 0;
      const total = Number(item.total_price) || quantity * unit;
      const cells = [
        item.upc || "",
        item.matched_name || item.item_name || "",
        item.brand || "",
        quantity,
        unit.toFixed(2),
        total.toFixed(2),
        item.category || "",
        item.supplier || supplier || "",
      ];
      return cells
        .map((value) => {
          const str = String(value);
          return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
        })
        .join(",");
    })
    .join("\n");
}
