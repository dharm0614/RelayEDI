import { sendEdiExportEmail, emailProviderReady } from "./emailService.js";
import { dequeueJob, enqueueJob } from "./cacheService.js";
import { trackEvent } from "./analyticsService.js";
import { generateAbcExport } from "./abcExport.js";
import { AppError } from "../utils/errors.js";

let gapFillRunning = false;
const gapFillInflight = new Set();

function isGapJob(job) {
  return job?.type === "gap_fill" || job?.type === "gap_aggregate";
}

function gapJobKey(job) {
  return job?.invoice_id != null ? `inv:${Number(job.invoice_id)}` : `all:${job?.limit || 40}`;
}

export async function sendInvoiceEdiNow({ invoiceId, toEmail, storeName, userId, fromUserEmail, fromUserName }) {
  const to = String(toEmail || "").trim();
  if (!to) throw new AppError("Enter an email address.", 400);
  if (!emailProviderReady()) {
    throw new AppError("Email is not set up on the server. Download EDI instead.", 503);
  }
  const generated = await generateAbcExport(invoiceId);
  await sendEdiExportEmail({
    email: to,
    storeName: storeName || generated.invoice.store_name || "store",
    invoice: {
      ...generated.invoice,
      supplier_name: generated.invoice.supplier || generated.invoice.supplier_name,
    },
    edi: generated.abc,
    filename: generated.filename,
    fromUserEmail,
    fromUserName,
  });
  await trackEvent("edi_exported", {
    userId,
    storeName: storeName || generated.invoice.store_name,
    properties: { invoice_id: generated.invoice.id, channel: "email" },
  }).catch(() => {});
  return { to, filename: generated.filename };
}

export async function queueCsvEmail({ user, invoiceId, toEmail }) {
  return enqueueJob({
    type: "email_edi",
    user_id: user.id,
    store_name: user.store_name,
    invoice_id: invoiceId,
    to_email: toEmail || user.email,
    from_user_email: user.email,
    from_user_name: user.name || user.store_name,
  });
}

export const queueEdiEmail = queueCsvEmail;

export async function queueInvoiceBatch({ user, invoiceIds }) {
  return enqueueJob({
    type: "process_invoice_batch",
    user_id: user.id,
    store_name: user.store_name,
    invoice_ids: invoiceIds,
  });
}

async function handleBatch(job) {
  console.log(`Processing invoice batch for store ${job.store_name}: ${(job.invoice_ids || []).join(",")}`);
}

async function handleProcessInvoice(job) {
  const { resumeInvoiceProcessing } = await import("./invoiceService.js");
  await resumeInvoiceProcessing(job);
}

async function handleGapFill(job) {
  const { fillGapsForInvoice, fillAllOpenGaps } = await import("./gapFillerService.js");
  if (job.invoice_id) {
    await fillGapsForInvoice(job.invoice_id);
    return;
  }
  await fillAllOpenGaps({ limit: Number(job.limit) || 40 });
}

function startGapFill(job) {
  const id = gapJobKey(job);
  if (gapFillInflight.has(id)) return;
  if (gapFillRunning) {
    enqueueJob(job).catch(() => {});
    return;
  }
  gapFillRunning = true;
  gapFillInflight.add(id);
  handleGapFill(job)
    .catch((err) => {
      console.error("Gap fill job error:", err.message);
    })
    .finally(() => {
      gapFillRunning = false;
      gapFillInflight.delete(id);
    });
}

export async function queueMexicanRetailHarvest(opts = {}) {
  return enqueueJob({
    type: "mexican_retail_harvest",
    query_limit: opts.queryLimit,
    item_limit: opts.itemLimit,
    skip_retailers: opts.skipRetailers,
    skip_importers: opts.skipImporters,
    reset_cursor: opts.resetCursor,
  });
}

export async function processNextJob() {
  while (true) {
    const job = await dequeueJob({ allowGap: !gapFillRunning });
    if (!job) return null;
    if (isGapJob(job)) {
      startGapFill(job);
      continue;
    }
    if (job.type === "email_edi" || job.type === "email_csv") {
      await sendInvoiceEdiNow({
        invoiceId: job.invoice_id,
        toEmail: job.to_email,
        storeName: job.store_name,
        userId: job.user_id,
        fromUserEmail: job.from_user_email,
        fromUserName: job.from_user_name,
      });
    } else if (job.type === "process_invoice_batch") {
      await handleBatch(job);
    } else if (job.type === "process_invoice") {
      await handleProcessInvoice(job);
    } else if (job.type === "mexican_retail_harvest") {
      const { runMexicanRetailHarvest } = await import("./mexicanRetailHarvestService.js");
      await runMexicanRetailHarvest({
        queryLimit: job.query_limit,
        itemLimit: job.item_limit,
        skipRetailers: job.skip_retailers,
        skipImporters: job.skip_importers,
        resetCursor: job.reset_cursor,
      });
    } else {
      console.warn("Unknown job type", job.type);
    }
    return job;
  }
}

export function startJobWorker() {
  const timer = setInterval(async () => {
    try {
      await processNextJob();
    } catch (err) {
      console.error("Job worker error:", err);
    }
  }, 2000);
  timer.unref?.();
  return timer;
}
