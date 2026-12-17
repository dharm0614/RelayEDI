import { query } from "../lib/db.js";
import { buildModisoftCsv } from "./csvExport.js";
import { posRows } from "./invoiceOrganize.js";
import { decryptSecret } from "../utils/crypto.js";

const POS_SYSTEMS = ["modisoft", "square", "toast", "csv"];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, options, attempts = 3) {
  let lastError;
  for (let i = 0; i < attempts; i += 1) {
    try {
      const response = await fetch(url, options);
      if (response.status >= 500 && i < attempts - 1) {
        await sleep(400 * 2 ** i);
        continue;
      }
      return response;
    } catch (err) {
      lastError = err;
      if (i === attempts - 1) throw err;
      await sleep(400 * 2 ** i);
    }
  }
  throw lastError || new Error("Request failed.");
}

export function storePosCredentials(store) {
  const apiKey = decryptSecret(store.pos_api_key_encrypted);
  let config = {};
  try {
    config = JSON.parse(decryptSecret(store.pos_config_encrypted) || "{}");
  } catch {
    config = {};
  }
  return {
    system: store.connected_pos_system || store.pos_system || "modisoft",
    apiKey: apiKey || process.env[`${String(store.pos_system || "modisoft").toUpperCase()}_ACCESS_TOKEN`] || "",
    config,
  };
}

export function csvPayload(invoice, items) {
  return buildModisoftCsv(items, invoice?.supplier || "");
}

export async function csvGenerateAndDownload(invoiceData) {
  return {
    system: "csv",
    status: "success",
    csv: csvPayload(invoiceData.invoice, invoiceData.items),
    lines: invoiceData.items?.length || 0,
    message: "CSV generated.",
  };
}

export async function modisoftUploadInvoice(storeId, invoiceData, apiKey) {
  const rows = posRows(invoiceData.items, invoiceData.invoice?.supplier);
  const url =
    invoiceData.config?.apiUrl ||
    process.env.MODISOFT_API_URL ||
    "";
  if (!apiKey) {
    throw new Error("Add a Modisoft API key in Connected Systems.");
  }
  if (!url) {
    throw new Error("Set a Modisoft API URL in Connected Systems (or MODISOFT_API_URL).");
  }
  const response = await fetchWithRetry(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiKey}`,
      "x-api-key": apiKey,
    },
    body: JSON.stringify({
      store_id: storeId,
      invoice_number: invoiceData.invoice?.invoice_number,
      supplier: invoiceData.invoice?.supplier,
      items: rows.map((row) => ({
        upc: row.upc,
        item_description: row.item_description,
        brand: row.brand,
        quantity: row.quantity,
        unit_cost: row.unit_cost,
        total_cost: row.total_cost,
        category: row.category,
        supplier: row.supplier,
      })),
    }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Modisoft rejected the upload (${response.status}): ${text.slice(0, 240)}`);
  }
  return { system: "modisoft", status: "success", lines: rows.length, response: text.slice(0, 500) };
}

export async function squareUploadInvoice(storeId, invoiceData, token) {
  if (!token) throw new Error("Add a Square access token in Connected Systems.");
  const sandbox = token.startsWith("EAAA") === false && (process.env.SQUARE_ENVIRONMENT === "sandbox" || token.includes("sandbox"));
  const host = process.env.SQUARE_API_BASE || (sandbox ? "https://connect.squareupsandbox.com" : "https://connect.squareup.com");
  const objects = posRows(invoiceData.items).map((row, index) => {
    const sku = row.upc || `line-${index + 1}`;
    const id = `#item_${sku}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60);
    const varId = `#var_${sku}`.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60);
    return {
      type: "ITEM",
      id,
      item_data: {
        name: row.item_description || sku,
        variations: [
          {
            type: "ITEM_VARIATION",
            id: varId,
            item_variation_data: {
              name: row.pack_size || "Regular",
              sku,
              pricing_type: "FIXED_PRICING",
              price_money: { amount: Math.round(Number(row.unit_cost || 0) * 100), currency: "USD" },
              track_inventory: true,
            },
          },
        ],
      },
    };
  });
  const response = await fetchWithRetry(`${host}/v2/catalog/batch-upsert`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      "square-version": "2024-12-18",
    },
    body: JSON.stringify({
      idempotency_key: `invoice-${invoiceData.invoice?.id || storeId}-${Date.now()}`,
      batches: [{ objects }],
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.errors?.[0]?.detail || `Square catalog sync failed (${response.status}).`);
  }
  return { system: "square", status: "success", lines: objects.length, response: payload };
}

export async function toastUploadInvoice(storeId, invoiceData, token) {
  if (!token) throw new Error("Add a Toast access token in Connected Systems.");
  const restaurantGuid = invoiceData.config?.restaurantGuid || process.env.TOAST_RESTAURANT_GUID;
  if (!restaurantGuid) {
    throw new Error("Add a Toast restaurant GUID in Connected Systems.");
  }
  const host = invoiceData.config?.apiUrl || process.env.TOAST_API_BASE || "https://ws-sandbox-api.eng.toasttab.com";
  const rows = posRows(invoiceData.items);
  const response = await fetchWithRetry(`${host}/inventory/v1/items`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
      "toast-restaurant-external-id": restaurantGuid,
    },
    body: JSON.stringify({
      store_id: storeId,
      items: rows.map((row) => ({
        name: row.item_description,
        upc: row.upc,
        price: row.unit_cost,
        quantity: row.quantity,
        category: row.category,
      })),
    }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Toast rejected the inventory sync (${response.status}): ${text.slice(0, 240)}`);
  }
  return { system: "toast", status: "success", lines: rows.length, response: text.slice(0, 500) };
}

export const modisoft = { uploadInvoice: modisoftUploadInvoice };
export const square = { uploadInvoice: squareUploadInvoice };
export const toast = { uploadInvoice: toastUploadInvoice };
export const csv = { generateAndDownload: csvGenerateAndDownload };

async function writeLog({ store, invoice, posSystem, status, errorMessage, response }) {
  await query(
    `INSERT INTO pos_sync_logs (store_id, invoice_id, pos_system, status, error_message, response)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [store.id, invoice?.id || null, posSystem, status, errorMessage || null, JSON.stringify(response || {})]
  );
  if (invoice?.id) {
    await query(
      `INSERT INTO pos_syncs (invoice_id, pos_system, status, response)
       VALUES ($1, $2, $3, $4::jsonb)`,
      [invoice.id, posSystem, status === "success" ? "success" : "failed", JSON.stringify(response || {})]
    );
  }
}

export async function testPosConnection(store) {
  const creds = storePosCredentials(store);
  const system = creds.system;
  if (system === "csv") {
    return { status: "ok", system, message: "CSV download is always available." };
  }
  if (!creds.apiKey) {
    return { status: "error", system, message: `Add a ${system} credential, then test again.` };
  }
  try {
    if (system === "square") {
      const sandbox = process.env.SQUARE_ENVIRONMENT === "sandbox" || creds.apiKey.includes("sandbox");
      const host = process.env.SQUARE_API_BASE || (sandbox ? "https://connect.squareupsandbox.com" : "https://connect.squareup.com");
      const response = await fetchWithRetry(`${host}/v2/locations`, {
        headers: { authorization: `Bearer ${creds.apiKey}`, "square-version": "2024-12-18" },
      });
      if (!response.ok) throw new Error(`Square returned ${response.status}.`);
      return { status: "ok", system, message: "Square token accepted." };
    }
    if (system === "toast") {
      if (!creds.config.restaurantGuid && !process.env.TOAST_RESTAURANT_GUID) {
        return { status: "error", system, message: "Add a Toast restaurant GUID." };
      }
      return { status: "ok", system, message: "Toast credentials saved. A live ping runs on the first sync." };
    }
    if (!creds.config.apiUrl && !process.env.MODISOFT_API_URL) {
      return { status: "error", system, message: "Add a Modisoft API URL to test the connection." };
    }
    const url = creds.config.apiUrl || process.env.MODISOFT_API_URL;
    const response = await fetchWithRetry(url, {
      method: "GET",
      headers: { authorization: `Bearer ${creds.apiKey}`, "x-api-key": creds.apiKey },
    });
    if (response.status >= 500) throw new Error(`Modisoft returned ${response.status}.`);
    return { status: "ok", system, message: "Modisoft endpoint accepted the credential." };
  } catch (err) {
    return { status: "error", system, message: err.message };
  }
}

export async function syncInvoiceToPos({ store, invoice, items }) {
  const creds = storePosCredentials(store);
  const system = POS_SYSTEMS.includes(creds.system) ? creds.system : "modisoft";
  const payload = { invoice, items, config: creds.config };

  if (system === "csv") {
    const result = await csvGenerateAndDownload(payload);
    await writeLog({ store, invoice, posSystem: "csv", status: "success", response: { lines: result.lines } });
    return { ...result, pos_system: "csv", fallback_csv: true };
  }

  try {
    let result;
    if (system === "square") result = await squareUploadInvoice(store.id, payload, creds.apiKey);
    else if (system === "toast") result = await toastUploadInvoice(store.id, payload, creds.apiKey);
    else result = await modisoftUploadInvoice(store.id, payload, creds.apiKey);
    await writeLog({ store, invoice, posSystem: system, status: "success", response: result });
    return {
      ...result,
      pos_system: system,
      message: `Successfully uploaded ${result.lines} items to ${system === "modisoft" ? "Modisoft" : system === "square" ? "Square" : "Toast"}`,
    };
  } catch (err) {
    const csvText = csvPayload(invoice, items);
    await writeLog({
      store,
      invoice,
      posSystem: system,
      status: "failed",
      errorMessage: err.message,
      response: { error: err.message },
    });
    return {
      system,
      pos_system: system,
      status: "failed",
      error: err.message,
      lines: items.length,
      fallback_csv: true,
      csv: csvText,
      message: `${err.message} Download the CSV as a backup.`,
    };
  }
}
