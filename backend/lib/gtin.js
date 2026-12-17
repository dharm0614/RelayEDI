/** GS1 check-digit helpers for UPC-A / EAN / GTIN. */

export function digitsOnly(value) {
  return String(value || "").replace(/\D/g, "");
}

export function gtinCheckDigit(body) {
  const digits = digitsOnly(body);
  const fullLen = digits.length + 1;
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    const n = Number(digits[i]);
    const pos = i + 1;
    if (fullLen === 12 || fullLen === 8) {
      sum += n * (pos % 2 === 1 ? 3 : 1);
    } else {
      sum += n * (pos % 2 === 0 ? 3 : 1);
    }
  }
  return String((10 - (sum % 10)) % 10);
}

export function isValidGtin(value) {
  const digits = digitsOnly(value);
  if (![8, 12, 13, 14].includes(digits.length)) return false;
  return digits.slice(-1) === gtinCheckDigit(digits.slice(0, -1));
}

export function normalizeGtin(value, fallback = "") {
  let digits = digitsOnly(value);
  const hint = digitsOnly(fallback);
  if (digits.length === 11 && hint.length === 12 && hint.endsWith(digits)) digits = hint;
  if (digits.length === 12 && hint.length === 13 && hint.endsWith(digits)) digits = hint;
  if (digits.length === 11) {
    const appended = `${digits}${gtinCheckDigit(digits)}`;
    if (isValidGtin(appended)) digits = appended;
  }
  if (digits.length === 11 && isValidGtin(`0${digits}`)) digits = `0${digits}`;
  if (digits.length === 12 && !isValidGtin(digits) && isValidGtin(`0${digits}`)) digits = `0${digits}`;
  if (digits.length === 13 && digits.startsWith("0") && isValidGtin(digits.slice(1))) {
    return digits.slice(1);
  }
  if (![8, 12, 13, 14].includes(digits.length) && [8, 12, 13, 14].includes(hint.length)) {
    digits = hint;
  }
  return digits;
}

export function looksLikeBarcode(value) {
  const digits = digitsOnly(value);
  return digits.length >= 8 && digits.length <= 14;
}

/**
 * GS1 company prefix used to pull sibling SKUs when the catalog brand
 * field is a flavor ("Pineapple") instead of the real brand.
 * Leading zeros are stripped, then the first 7 digits. Skip short codes.
 */
export function companyPrefix(upc) {
  const digits = digitsOnly(upc).replace(/^0+/, "");
  if (digits.length < 11) return "";
  return digits.slice(0, 7);
}

function firstValidOrFirst(codes) {
  const normalized = codes.map((code) => normalizeGtin(code)).filter((code) => code.length >= 8);
  if (!normalized.length) return null;
  return normalized.find((code) => isValidGtin(code)) || normalized[0];
}

/**
 * Pull a barcode that is printed inside invoice text, including Pepsi-style
 * UPC-A groups like 0-12000-61331-3. Check digit is preferred but not required:
 * the printed digits are the source of truth.
 */
export function extractPrintedBarcode(value) {
  const text = String(value || "");
  if (!text.trim()) return null;

  const upcA = [
    ...text.matchAll(/\b(\d)[\s\-–—]+(\d{5})[\s\-–—]+(\d{5})[\s\-–—]+(\d)\b/g),
  ].map((row) => `${row[1]}${row[2]}${row[3]}${row[4]}`);
  const fromUpcA = firstValidOrFirst(upcA);
  if (fromUpcA) return fromUpcA;

  const ean13 = [
    ...text.matchAll(/\b(\d)[\s\-–—]+(\d{6})[\s\-–—]+(\d{5})[\s\-–—]+(\d)\b/g),
  ].map((row) => `${row[1]}${row[2]}${row[3]}${row[4]}`);
  const fromEan = firstValidOrFirst(ean13);
  if (fromEan) return fromEan;

  const compact = [...text.matchAll(/(?<!\d)(\d{12,14})(?!\d)/g)].map((row) => row[1]);
  // Printed digits are the source of truth. Prefer a valid check digit, but keep
  // the compact EAN/UPC when OCR or a wholesaler sheet prints a bad checksum
  // (Mexico Central Zambos 7500894811041 and similar).
  return firstValidOrFirst(compact);
}

/** Remove a printed barcode from invoice text so the remaining name can be aliased. */
export function stripPrintedBarcode(value) {
  const text = String(value || "");
  if (!text.trim()) return "";
  const compact = extractPrintedBarcode(text);
  let stripped = text
    .replace(/\b\d[\s\-–—]+\d{5}[\s\-–—]+\d{5}[\s\-–—]+\d\b/g, " ")
    .replace(/\b\d[\s\-–—]+\d{6}[\s\-–—]+\d{5}[\s\-–—]+\d\b/g, " ");
  if (compact) {
    stripped = stripped.replace(new RegExp(`(?<!\\d)${compact}(?!\\d)`), " ");
  }
  return stripped.replace(/\s+/g, " ").trim();
}
