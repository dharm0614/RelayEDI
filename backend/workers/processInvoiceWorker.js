import { processInvoiceUpload } from "../services/invoiceService.js";

export { processInvoiceUpload };

export async function handleProcessInvoiceJob(job) {
  return processInvoiceUpload(job);
}
