import { appendInvoiceFiles, endpoints, uploadMultiInvoice } from "../api/client.js";
import { prepareUploadFiles } from "./prepareUpload.js";
import { friendlyProcessingError } from "./processingError.js";

const jobs = new Map();
const listeners = new Set();

function emit() {
  const snapshot = listUploadJobs();
  for (const listener of listeners) listener(snapshot);
}

function patch(id, update) {
  const current = jobs.get(id);
  if (!current) return;
  jobs.set(id, { ...current, ...update });
  emit();
}

export function listUploadJobs() {
  return [...jobs.values()];
}

export function subscribeUploadJobs(listener) {
  listeners.add(listener);
  listener(listUploadJobs());
  return () => listeners.delete(listener);
}

function newId(prefix) {
  return `${prefix}-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
}

function isTransientPollError(err) {
  const status = Number(err?.status || 0);
  return status === 429 || /too many requests/i.test(String(err?.message || ""));
}

function deriveStage(invoice) {
  const items = invoice?.items || [];
  if (!items.length) return { stage: "ocr", message: "Reading invoice (OCR)" };
  return { stage: "upc", message: "Matching UPCs" };
}

async function waitForReady(orgId, storeId, invoiceId, jobId) {
  for (let attempt = 0; attempt < 180; attempt += 1) {
    try {
      const data = await endpoints.invoice(orgId, storeId, invoiceId);
      const status = data.invoice?.processing_status || "ready";
      if (status === "ready") return data.invoice;
      if (status === "failed") {
        throw new Error(friendlyProcessingError(data.invoice?.processing_error || "Could not read those pages."));
      }
      if (jobId) patch(jobId, deriveStage(data.invoice));
    } catch (err) {
      if (!isTransientPollError(err)) throw err;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return null;
}

export function startInvoiceUpload({ orgId, storeId, files, metadata = {} }) {
  const id = newId("upload");
  const pageCount = files.length;
  jobs.set(id, {
    id,
    kind: "upload",
    status: "preparing",
    stage: "uploaded",
    orgId,
    storeId,
    invoiceId: null,
    pageCount,
    error: null,
    message: `Preparing ${pageCount} page${pageCount === 1 ? "" : "s"}`,
  });
  emit();

  let resolveCreated;
  let rejectCreated;
  const created = new Promise((resolve, reject) => {
    resolveCreated = resolve;
    rejectCreated = reject;
  });

  const done = (async () => {
    try {
      const prepared = await prepareUploadFiles(files);
      patch(id, { status: "uploading", stage: "uploaded", message: `Sending ${pageCount} page${pageCount === 1 ? "" : "s"}` });
      const data = await uploadMultiInvoice(orgId, storeId, prepared, metadata);
      const invoice = data.invoice || data;
      const invoiceId = invoice.id || data.invoice_id;
      patch(id, {
        status: "processing",
        stage: "ocr",
        invoiceId,
        storeId: invoice.store_id || storeId,
        message: "Reading invoice (OCR)",
      });
      resolveCreated({ invoice, invoiceId, data });
      const ready = await waitForReady(orgId, invoice.store_id || storeId, invoiceId, id);
      patch(id, {
        status: ready ? "ready" : "processing",
        stage: ready ? "edi" : "upc",
        message: ready ? "EDI ready" : "Matching UPCs",
      });
      return ready || invoice;
    } catch (err) {
      patch(id, { status: "failed", error: err.message, message: err.message });
      rejectCreated(err);
      throw err;
    } finally {
      setTimeout(() => {
        const job = jobs.get(id);
        if (job && (job.status === "ready" || job.status === "failed")) {
          jobs.delete(id);
          emit();
        }
      }, 12000);
    }
  })();

  created.catch(() => {});
  done.catch(() => {});
  return { id, created, done };
}

export function startInvoiceAppend({ orgId, storeId, invoiceId, files }) {
  const id = newId("append");
  const pageCount = files.length;
  jobs.set(id, {
    id,
    kind: "append",
    status: "preparing",
    orgId,
    storeId,
    invoiceId,
    pageCount,
    error: null,
    stage: "uploaded",
    message: `Adding ${pageCount} page${pageCount === 1 ? "" : "s"}`,
  });
  emit();

  let resolveCreated;
  let rejectCreated;
  const created = new Promise((resolve, reject) => {
    resolveCreated = resolve;
    rejectCreated = reject;
  });

  const done = (async () => {
    try {
      const prepared = await prepareUploadFiles(files);
      patch(id, { status: "uploading", stage: "uploaded", message: "Sending added pages" });
      const data = await appendInvoiceFiles(orgId, storeId, invoiceId, prepared);
      patch(id, { status: "processing", stage: "ocr", message: "Reading added pages (OCR)" });
      resolveCreated(data);
      const ready = await waitForReady(orgId, storeId, invoiceId, id);
      patch(id, {
        status: ready ? "ready" : "processing",
        stage: ready ? "edi" : "upc",
        message: ready ? "EDI ready" : "Matching UPCs",
      });
      return ready || data.invoice;
    } catch (err) {
      patch(id, { status: "failed", error: err.message, message: err.message });
      rejectCreated(err);
      throw err;
    } finally {
      setTimeout(() => {
        const job = jobs.get(id);
        if (job && (job.status === "ready" || job.status === "failed")) {
          jobs.delete(id);
          emit();
        }
      }, 12000);
    }
  })();

  created.catch(() => {});
  done.catch(() => {});
  return { id, created, done };
}

export function startInvoiceReread({ orgId, storeId, invoiceId, files = [] }) {
  const id = newId("reread");
  jobs.set(id, {
    id,
    kind: "reread",
    status: "preparing",
    orgId,
    storeId,
    invoiceId,
    pageCount: files.length,
    error: null,
    stage: "uploaded",
    message: "Re-reading invoice pages",
  });
  emit();

  let resolveCreated;
  let rejectCreated;
  const created = new Promise((resolve, reject) => {
    resolveCreated = resolve;
    rejectCreated = reject;
  });

  const done = (async () => {
    try {
      const prepared = await prepareUploadFiles(files);
      patch(id, { status: "uploading", stage: "uploaded", message: "Sending pages to re-read" });
      const data = await endpoints.reprocessInvoice(orgId, storeId, invoiceId, prepared);
      patch(id, { status: "processing", stage: "ocr", message: "Re-reading invoice (OCR)" });
      resolveCreated(data);
      const ready = await waitForReady(orgId, storeId, invoiceId, id);
      patch(id, {
        status: ready ? "ready" : "processing",
        stage: ready ? "edi" : "upc",
        message: ready ? "EDI ready" : "Matching UPCs",
      });
      return ready || data.invoice;
    } catch (err) {
      patch(id, { status: "failed", error: err.message, message: err.message });
      rejectCreated(err);
      throw err;
    } finally {
      setTimeout(() => {
        const job = jobs.get(id);
        if (job && (job.status === "ready" || job.status === "failed")) {
          jobs.delete(id);
          emit();
        }
      }, 12000);
    }
  })();

  created.catch(() => {});
  done.catch(() => {});
  return { id, created, done };
}
