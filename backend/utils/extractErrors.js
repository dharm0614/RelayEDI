export const EXTRACT_TIMEOUT_MESSAGE =
  "Those pages took too long to read. Wait a moment and try again, one photo at a time if the invoice has several pages.";
export const EXTRACT_BUSY_MESSAGE = "The reader is busy. Wait a minute and try again.";
export const EXTRACT_FAILED_MESSAGE = "Could not read those pages. Try a clearer photo, one page at a time.";
export const EXTRACT_FAILED_PDF_MESSAGE =
  "Could not read this PDF. If it is a photo scan, photograph each page and upload those images.";
export const EXTRACT_SCANNED_PDF_MESSAGE =
  "This PDF has too many pages to read at once. Split it into a smaller file, or photograph the pages.";

function messageOf(err) {
  if (err == null) return "";
  if (typeof err === "string") return err;
  return String(err.message || "");
}

export function isTimeoutExtractError(err) {
  const name = String(err?.name || "");
  const msg = messageOf(err);
  if (name === "TimeoutError" || name === "AbortError") return true;
  if (/aborted due to timeout/i.test(msg)) return true;
  if (/the operation was aborted/i.test(msg)) return true;
  if (/timeout/i.test(msg) && /abort/i.test(msg)) return true;
  return false;
}

export function isRetryableExtractError(err) {
  if (isTimeoutExtractError(err)) return false;
  const status = Number(err?.status || 0);
  if (status === 429 || status === 529) return true;
  if (status >= 500 && status < 600) return true;
  const msg = messageOf(err);
  if (/\(429\)|\(529\)|\(50\d\)/i.test(msg)) return true;
  if (/rate.?limit|overloaded/i.test(msg)) return true;
  return false;
}

export function userVisibleExtractError(err) {
  const msg = messageOf(err);
  if (!msg) return EXTRACT_FAILED_MESSAGE;
  if (
    msg === EXTRACT_TIMEOUT_MESSAGE ||
    msg === EXTRACT_BUSY_MESSAGE ||
    msg === EXTRACT_FAILED_MESSAGE ||
    msg === EXTRACT_FAILED_PDF_MESSAGE ||
    msg === EXTRACT_SCANNED_PDF_MESSAGE
  ) {
    return msg;
  }
  if (/no selectable text|probably a scan|too many pages to read/i.test(msg)) return EXTRACT_SCANNED_PDF_MESSAGE;
  if (/\.pdf\b|application\/pdf|digital pdf|selectable text/i.test(msg)) return EXTRACT_FAILED_PDF_MESSAGE;
  if (isTimeoutExtractError(err) || /timeout of \d+ms exceeded/i.test(msg)) {
    return EXTRACT_TIMEOUT_MESSAGE;
  }
  const status = Number(err?.status || 0);
  if (status === 429 || status === 529 || /rate.?limit|overloaded|\(429\)|\(529\)|too many requests/i.test(msg)) {
    return EXTRACT_BUSY_MESSAGE;
  }
  if (status >= 500 || /Invoice extraction failed \(5\d\d\)/i.test(msg)) {
    return "The reader had a problem. Wait a moment and try again.";
  }
  if (/Failed to parse|No line items|Empty extraction|No JSON object/i.test(msg)) {
    return err?.isPdf ? EXTRACT_FAILED_PDF_MESSAGE : EXTRACT_FAILED_MESSAGE;
  }
  if (/anthropic|claude|api\.anthropic/i.test(msg)) {
    return err?.isPdf ? EXTRACT_FAILED_PDF_MESSAGE : EXTRACT_FAILED_MESSAGE;
  }
  return msg;
}
