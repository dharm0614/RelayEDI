const TIMEOUT_MESSAGE =
  "Those pages took too long to read. Wait a moment and try again, one photo at a time if the invoice has several pages.";
const BUSY_MESSAGE = "The reader is busy. Wait a minute and try again.";
const FAILED_MESSAGE = "Could not read those pages. Try a clearer photo, one page at a time.";
const FAILED_PDF_MESSAGE =
  "Could not read this PDF. If it is a photo scan, photograph each page and upload those images.";
const SCANNED_PDF_MESSAGE =
  "This PDF has too many pages to read at once. Split it into a smaller file, or photograph the pages.";

export function friendlyProcessingError(message) {
  const msg = String(message || "").trim();
  if (!msg) return FAILED_MESSAGE;
  if (
    msg === FAILED_PDF_MESSAGE ||
    msg === SCANNED_PDF_MESSAGE ||
    msg === TIMEOUT_MESSAGE ||
    msg === BUSY_MESSAGE
  ) {
    return msg;
  }
  if (/no selectable text|probably a scan|too many pages to read/i.test(msg)) return SCANNED_PDF_MESSAGE;
  if (/aborted due to timeout|the operation was aborted|TimeoutError|AbortError/i.test(msg)) {
    return TIMEOUT_MESSAGE;
  }
  if (/timeout of \d+ms exceeded/i.test(msg)) return TIMEOUT_MESSAGE;
  if (/\(429\)|\(529\)|rate.?limit|overloaded|too many requests/i.test(msg)) return BUSY_MESSAGE;
  if (/\.pdf\b|application\/pdf/i.test(msg)) return FAILED_PDF_MESSAGE;
  if (/anthropic|claude|api\.anthropic/i.test(msg)) return FAILED_MESSAGE;
  return msg;
}
