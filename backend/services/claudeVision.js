import { getClaudeApiKey, isUsableClaudeApiKey, requireClaudeApiKey } from "../lib/claudeApiKey.js";
import { extractPrintedBarcode, looksLikeBarcode, normalizeGtin } from "../lib/gtin.js";
import { applySupplierGuard, extractPromptAddendum } from "../lib/supplierName.js";
import {
  EXTRACT_FAILED_PDF_MESSAGE,
  EXTRACT_SCANNED_PDF_MESSAGE,
  isRetryableExtractError,
  userVisibleExtractError,
} from "../utils/extractErrors.js";
import { extractSize, parsePackAndSize } from "./sizeExtractorService.js";
import { parseDigitalInvoiceText } from "./digitalInvoiceExtract.js";
import { extractPdfPageLines, isPdfUpload, pdfHasSelectableText, renderPdfPageJpegs } from "./pdfTextService.js";

export const MAX_SCANNED_PDF_PAGES = 20;
export const MAX_UNPARSED_DIGITAL_PDF_PAGES = 8;

export function pdfVisionFallback(extractedPdf) {
  if (!extractedPdf) return "vision";
  const pages = Number(extractedPdf.page_count) || 0;
  if (pdfHasSelectableText(extractedPdf)) {
    return pages > MAX_UNPARSED_DIGITAL_PDF_PAGES ? "reject_digital" : "vision";
  }
  return pages > MAX_SCANNED_PDF_PAGES ? "reject_scanned" : "vision";
}

const CLAUDE_MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-4-6";
const EXTRACT_PROMPT = `Read the invoice photo character by character. Copy every printed column on every line. Do not skip lines and do not invent values that are not on the page.

COPY THE NAME EXACTLY. Keep the pack/size tail. If the sheet says JUMEX LATA MANGO 12X16.9oz, the item_name must still contain 12X16.9oz.

PACK AND SIZE:
Wholesale lines look like BRAND + FLAVOR + [count]X[size] or [count]/[size].
The number BEFORE x or / is units in the case. The number AFTER x or / is the individual can or bottle size.
- JUMEX LATA MANGO 12X16.9oz → size 16.9oz, units_per_case 12, bulk_format 12x16.9oz
- JARRITO MANDARINA 24X13oz → size 13oz, units_per_case 24
- ALOEVINE SABOR PINA 20X500 ML → size 500ml, units_per_case 20
- ALOEVINE SABOR MANGO 12X1.5LT → size 1.5L, units_per_case 12
- RAPTOR ENERGY DRINK PLASTIC 24/20oz → size 20oz, units_per_case 24
- ELECTROLIT BEBIDA MORA AZUL 12/625ml → size 625ml, units_per_case 12
- BOING TETRA DURAZNO 12/1 LT → size 1L, units_per_case 12
- VOLT BLUE ENERGY 15X16 OZ → size 16oz, units_per_case 15
Printed size wins. Never replace 16.9oz with 11.3oz or any other catalog size.
The leading quantity column (often 1) is cases ordered, not the pack count.

UPC / SKU / CODES:
Copy every item code, SKU, product number, and barcode on the line.
Distributor lines (Pepsi, Coke, and similar) often print the UPC inside the product name as 0-11111-11111-0 or 0-22222-22222-0. That grouped code IS the barcode. Put the 12 digits in upc (011111111110). Do not leave upc null when that pattern is on the line.
Mexican wholesalers (Mexico Central and similar) print a 13-digit EAN starting with 750 in a barcode column next to the product name. Copy that number into upc. Also keep it on item_name when it is printed there. Example: ZAMBOS CEVICHE 24/5.46 OZ 7500894811041 → upc 7500894811041.
Mexico Central "List All PRINT" / DSD catalog checklists and CamScanner order sheets: copy EVERY product row on every page, including unchecked rows. Checkmarks are not a filter. Copy the size/measure column onto item_name and size (25.4 Oz, 500 ml, 185 gr, 1.5 LT, Medio Litro). Section headers (SODAS, ABARROTES, DULCERIA, TORTILLAS, DSD, SABRITAS, JAPONES, MEXICAN GROCERIES) are not items. Keep Spanish names (Jugo Zanamia con Durazno, Aloevine Sabor Piña, Sabritas Cheto Bola). If a barcode column exists, copy those digits into upc.
Coke/Pepsi material codes like 200ZPLBTN1X12 GLAC VWTR or 20Z CN 24 COKE are still the product name: copy them exactly. 20Z/200Z is ounces, PLBTN/CN is the bottle or can, 1X12 is the case pack, and short tokens (GLAC VWTR, DSANI, SPRT) are the brand. Leave upc null unless a real barcode is printed. Do not guess a UPC.
If an 8 to 14 digit number is printed, put it in upc. Shorter supplier codes go in sku.
If no barcode is printed, leave upc null. Do not guess a UPC.

Also extract supplier name and address, invoice number, date, PO, payment terms, every line, subtotal, tax, total.
quantity = cases from the qty column.
unit_price / extended_price = printed case price and line total.

supplier_name = the wholesaler/distributor who issued the invoice (letterhead / FROM / remit-to).
customer_name = SOLD TO / SHIP TO / BILL TO / the store receiving the goods.
Never put the store or customer name in supplier_name.

Return JSON only, no markdown:
{"supplier_name":"...","customer_name":"...","supplier_address":"...","supplier_phone":"...","supplier_tax_id":"...","invoice_number":"...","invoice_date":"YYYY-MM-DD","po_number":"...","payment_terms":"...","notes":"...","subtotal":0,"tax_amount":0,"total_amount":0,"items":[{"item_name":"JUMEX LATA MANGO 12X16.9oz","product_name":"JUMEX LATA MANGO 12X16.9oz","size":"16.9oz","sku":"...","quantity":1,"units_per_case":12,"bulk_format":"12x16.9oz","unit_of_measure":"case","unit_price":8.00,"extended_price":8.00,"tax":0,"upc":"..."}]}`;

function enrichExtractedItem(item) {
  const name = String(item.item_name || item.product_name || "").trim();
  const pack = parsePackAndSize(name) || parsePackAndSize(item.bulk_format);
  const size = extractSize(name) || item.size || item.product_size || pack?.size || null;
  const fromName = extractPrintedBarcode(name);
  let upc = fromName || item.upc || item.barcode || item.gtin || null;
  if (!looksLikeBarcode(upc)) {
    const fromSku = looksLikeBarcode(item.sku) ? item.sku : null;
    upc = fromSku || null;
  }
  if (upc && looksLikeBarcode(upc)) upc = normalizeGtin(upc);
  else upc = looksLikeBarcode(upc) ? upc : null;
  return {
    ...item,
    item_name: name,
    size,
    units_per_case: Number(item.units_per_case) || pack?.units_per_case || null,
    bulk_format:
      item.bulk_format ||
      (pack?.units_per_case && (pack.size || size) ? `${pack.units_per_case}x${pack.size || size}` : null),
    upc,
    barcode: item.barcode || upc || null,
    gtin: item.gtin || upc || null,
  };
}

export function parseInvoiceDate(value) {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const iso = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

export function parseExtractionJson(text) {
  if (!text || typeof text !== "string") {
    throw new Error("Empty extraction response");
  }

  let raw = text.trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) {
    raw = fenced[1].trim();
  }

  const firstBrace = raw.indexOf("{");
  const lastBrace = raw.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1) {
    throw new Error("No JSON object found in extraction response");
  }

  const parsed = JSON.parse(raw.slice(firstBrace, lastBrace + 1));
  if (!parsed || !Array.isArray(parsed.items)) {
    throw new Error("Extraction JSON missing items array");
  }

  const items = parsed.items.map((item) => {
    const quantity = Number(item.quantity) || 0;
    const unitPrice = Number(item.unit_price) || 0;
    const extended = Number(item.extended_price ?? item.total_price) || quantity * unitPrice;
    const enriched = enrichExtractedItem({
      ...item,
      item_name: String(item.item_name || item.product_name || "").trim(),
      size: item.size || item.product_size || null,
      bulk_format: item.bulk_format || item.pack_format || item.case_format || null,
      upc: item.upc || item.barcode || item.gtin || null,
    });
    return {
      item_name: enriched.item_name,
      size: enriched.size,
      sku: item.sku || null,
      quantity,
      bulk_format: enriched.bulk_format,
      units_per_case: enriched.units_per_case,
      unit_of_measure: item.unit_of_measure || item.uom || item.pack_size || null,
      unit_price: unitPrice,
      extended_price: extended,
      total_price: extended,
      tax: Number(item.tax ?? item.tax_amount) || 0,
      supplier: item.supplier || parsed.supplier_name || null,
      pack_size: item.pack_size || enriched.size || item.unit_of_measure || null,
      upc: enriched.upc,
      barcode: enriched.barcode,
      gtin: enriched.gtin,
    };
  });
  const lineTotal = items.reduce((sum, item) => sum + Number(item.extended_price || 0), 0);
  const taxTotal = items.reduce((sum, item) => sum + Number(item.tax || 0), 0);

  return {
    supplier_name: parsed.supplier_name || parsed.items[0]?.supplier || null,
    customer_name: parsed.customer_name || parsed.sold_to || parsed.ship_to || null,
    supplier_address: parsed.supplier_address || null,
    supplier_phone: parsed.supplier_phone || null,
    supplier_tax_id: parsed.supplier_tax_id || parsed.tax_id || null,
    invoice_date: parseInvoiceDate(parsed.invoice_date),
    invoice_number: parsed.invoice_number || null,
    po_number: parsed.po_number || parsed.purchase_order || null,
    payment_terms: parsed.payment_terms || null,
    notes: parsed.notes || parsed.special_instructions || null,
    subtotal: Number(parsed.subtotal) || lineTotal,
    tax_amount: Number(parsed.tax_amount ?? parsed.tax) || taxTotal,
    total_amount: Number(parsed.total_amount ?? parsed.total) || lineTotal + taxTotal,
    items,
  };
}

export function getMockExtraction() {
  return {
    source: "mock",
    supplier_name: "McLane Company",
    supplier_address: "4747 McLane Pkwy, Temple TX 76504",
    supplier_phone: "555-010-0100",
    supplier_tax_id: null,
    invoice_date: "2026-08-18",
    invoice_number: "INV-88421",
    po_number: "PO-10234",
    payment_terms: "Net 30",
    notes: null,
    subtotal: 569.44,
    tax_amount: 45.55,
    total_amount: 614.99,
    items: [
      { item_name: "Coca-Cola Classic 20oz", size: "20oz", quantity: 5, bulk_format: "24x5", unit_of_measure: "case", unit_price: 15, extended_price: 75, total_price: 75, tax: 6, supplier: "McLane Company", pack_size: "20oz" },
      { item_name: "Pepsi 20oz Bottle", size: "20oz", quantity: 4, bulk_format: "24x4", unit_of_measure: "case", unit_price: 14.5, extended_price: 58, total_price: 58, tax: 4.64, supplier: "McLane Company", pack_size: "20oz" },
      { item_name: "Doritos Nacho Cheese 9.25oz", quantity: 12, unit_of_measure: "case", unit_price: 3.29, extended_price: 39.48, total_price: 39.48, tax: 3.16, supplier: "McLane Company", pack_size: "9.25oz" },
      { item_name: "Lay's Classic Chips 8oz", quantity: 12, unit_of_measure: "case", unit_price: 3.19, extended_price: 38.28, total_price: 38.28, tax: 3.06, supplier: "McLane Company", pack_size: "8oz" },
      { item_name: "Monster Energy Original 16oz", quantity: 24, unit_of_measure: "case", unit_price: 2.15, extended_price: 51.6, total_price: 51.6, tax: 4.13, supplier: "McLane Company", pack_size: "16oz" },
      { item_name: "Red Bull Energy 8.4oz", quantity: 12, unit_of_measure: "case", unit_price: 2.49, extended_price: 29.88, total_price: 29.88, tax: 2.39, supplier: "McLane Company", pack_size: "8.4oz" },
      { item_name: "Snickers Bar 1.86oz", quantity: 36, unit_of_measure: "box", unit_price: 1.19, extended_price: 42.84, total_price: 42.84, tax: 3.43, supplier: "McLane Company", pack_size: "1.86oz" },
      { item_name: "Marlboro Red King Box", quantity: 10, unit_of_measure: "carton", unit_price: 9.85, extended_price: 98.5, total_price: 98.5, tax: 7.88, supplier: "McLane Company", pack_size: "20ct" },
      { item_name: "Bud Light 12pk Cans", quantity: 8, unit_of_measure: "case", unit_price: 12.99, extended_price: 103.92, total_price: 103.92, tax: 8.31, supplier: "McLane Company", pack_size: "12pk" },
      { item_name: "Jack Links Original Beef Jerky", quantity: 6, unit_of_measure: "each", unit_price: 5.49, extended_price: 32.94, total_price: 32.94, tax: 2.64, supplier: "McLane Company", pack_size: "3.25oz" },
    ],
  };
}

let extractInFlight = 0;

export function isInvoiceExtractBusy() {
  return extractInFlight > 0;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callClaudeExtract({ base64, mediaType, apiKey, timeoutMs, storeName, orgName }) {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: mediaType === "application/pdf" ? 24576 : 8192,
      messages: [
        {
          role: "user",
          content: [
            mediaType === "application/pdf"
              ? {
                  type: "document",
                  source: {
                    type: "base64",
                    media_type: "application/pdf",
                    data: base64,
                  },
                }
              : {
                  type: "image",
                  source: {
                    type: "base64",
                    media_type: mediaType && mediaType.startsWith("image/") ? mediaType : "image/jpeg",
                    data: base64,
                  },
                },
            {
              type: "text",
              text: `${EXTRACT_PROMPT}${extractPromptAddendum({ storeName, orgName })}`,
            },
          ],
        },
      ],
    }),
  });

  if (!response.ok) {
    const detail = await response.text();
    const error = new Error(`Invoice extraction failed (${response.status}): ${detail.slice(0, 500)}`);
    error.status = response.status;
    throw error;
  }

  const payload = await response.json();
  const text = (payload.content || [])
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");

  try {
    const extracted = applySupplierGuard(parseExtractionJson(text), { storeName, orgName });
    if (!extracted.items.length) {
      throw new Error("No line items extracted");
    }
    return { source: "claude", ...extracted };
  } catch (err) {
    const wrapped = new Error(`Failed to parse invoice extraction: ${err.message}`);
    wrapped.cause = err;
    wrapped.raw = text;
    throw wrapped;
  }
}

function invoiceItemKey(item) {
  const name = String(item?.item_name || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return `${name}|${item?.size || ""}|${item?.upc || item?.barcode || item?.gtin || ""}`;
}

function mergeExtractedPages(pages) {
  const usable = (pages || []).filter((page) => page?.items?.length);
  const header = usable[0] || pages?.[0] || {};
  const map = new Map();
  for (const page of usable) {
    for (const item of page.items || []) {
      const key = invoiceItemKey(item);
      if (!key.split("|")[0]) continue;
      if (map.has(key)) {
        const existing = map.get(key);
        const quantity = Number(existing.quantity || 0) + Number(item.quantity || 0);
        const extended =
          Number(existing.extended_price ?? existing.total_price ?? 0) +
          Number(item.extended_price ?? item.total_price ?? 0);
        existing.quantity = quantity;
        existing.extended_price = extended;
        existing.total_price = extended;
        if (!existing.upc && item.upc) existing.upc = item.upc;
        if (!existing.size && item.size) existing.size = item.size;
      } else {
        map.set(key, { ...item });
      }
    }
  }
  return {
    source: "claude",
    supplier_name: header.supplier_name || null,
    customer_name: header.customer_name || null,
    supplier_address: header.supplier_address || null,
    supplier_phone: header.supplier_phone || null,
    supplier_tax_id: header.supplier_tax_id || null,
    invoice_date: header.invoice_date || null,
    invoice_number: header.invoice_number || null,
    po_number: header.po_number || null,
    payment_terms: header.payment_terms || null,
    notes: header.notes || null,
    subtotal: Number(header.subtotal) || 0,
    tax_amount: Number(header.tax_amount) || 0,
    total_amount: Number(header.total_amount) || 0,
    items: Array.from(map.values()),
  };
}

async function callClaudeExtractWithRetry({ base64, mediaType, apiKey, timeoutMs, storeName, orgName }) {
  const attempts = Math.max(1, Number(process.env.CLAUDE_EXTRACT_RETRIES || 2));
  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await callClaudeExtract({
        base64,
        mediaType,
        apiKey,
        timeoutMs,
        storeName,
        orgName,
      });
    } catch (err) {
      lastErr = err;
      const retry = isRetryableExtractError(err) && attempt < attempts;
      if (!retry) break;
      const delay = Math.min(8000, 1500 * 2 ** (attempt - 1));
      console.warn(`Invoice extract retry ${attempt}/${attempts} in ${delay}ms:`, err.message);
      await sleep(delay);
    }
  }
  throw lastErr;
}

async function extractScannedPdfPages(jpegs, { apiKey, timeoutMs, storeName, orgName }) {
  const pages = [];
  for (const jpeg of jpegs || []) {
    const extracted = await callClaudeExtractWithRetry({
      base64: jpeg.base64,
      mediaType: jpeg.mediaType || "image/jpeg",
      apiKey,
      timeoutMs,
      storeName,
      orgName,
    });
    pages.push(extracted);
  }
  const merged = mergeExtractedPages(pages);
  if (!merged.items.length) throw new Error("No line items extracted");
  return merged;
}

export async function extractInvoiceFromImage({ base64, mediaType, buffer, storeName, orgName } = {}) {
  const bytes = buffer || (base64 ? Buffer.from(base64, "base64") : null);
  const pdf = isPdfUpload(mediaType, bytes);
  if (pdf && bytes?.length) {
    let extractedPdf;
    try {
      extractedPdf = await extractPdfPageLines(bytes);
    } catch (err) {
      console.warn("PDF text extract failed; sending the file to vision:", err.message);
      extractedPdf = null;
    }
    if (extractedPdf) {
      if (pdfHasSelectableText(extractedPdf)) {
        const digital = parseDigitalInvoiceText(extractedPdf.text);
        if (digital?.items?.length) return applySupplierGuard(digital, { storeName, orgName });
      }
      const fallback = pdfVisionFallback(extractedPdf);
      if (fallback === "reject_digital") {
        const err = new Error(EXTRACT_FAILED_PDF_MESSAGE);
        err.isPdf = true;
        throw err;
      }
      if (fallback === "reject_scanned") {
        const err = new Error(EXTRACT_SCANNED_PDF_MESSAGE);
        err.isPdf = true;
        throw err;
      }
    }

    const apiKey = requireClaudeApiKey("Invoice OCR");
    const timeoutMs = Number(process.env.CLAUDE_EXTRACT_TIMEOUT_MS || 90000);
    const pdfTimeoutMs = Math.max(timeoutMs, 120000);
    const pageCount = Number(extractedPdf?.page_count) || 0;
    if (pageCount >= 2 && !pdfHasSelectableText(extractedPdf)) {
      try {
        const jpegs = await renderPdfPageJpegs(bytes, { maxPages: MAX_SCANNED_PDF_PAGES });
        if (jpegs.length >= 2) {
          extractInFlight += 1;
          try {
            const extracted = await extractScannedPdfPages(jpegs, {
              apiKey,
              timeoutMs: pdfTimeoutMs,
              storeName,
              orgName,
            });
            return applySupplierGuard(extracted, { storeName, orgName });
          } finally {
            extractInFlight = Math.max(0, extractInFlight - 1);
          }
        }
      } catch (err) {
        console.warn("Scanned PDF page render failed; sending the file to vision:", err.message);
      }
    }

    extractInFlight += 1;
    try {
      const extracted = await callClaudeExtractWithRetry({
        base64: base64 || Buffer.from(bytes).toString("base64"),
        mediaType: "application/pdf",
        apiKey,
        timeoutMs: pdfTimeoutMs,
        storeName,
        orgName,
      });
      extracted.isPdf = true;
      return extracted;
    } catch (lastErr) {
      lastErr.isPdf = true;
      const wrapped = new Error(userVisibleExtractError(lastErr));
      wrapped.cause = lastErr;
      wrapped.status = lastErr?.status;
      wrapped.isPdf = true;
      throw wrapped;
    } finally {
      extractInFlight = Math.max(0, extractInFlight - 1);
    }
  }

  const apiKey = requireClaudeApiKey("Invoice OCR");


  const timeoutMs = Number(process.env.CLAUDE_EXTRACT_TIMEOUT_MS || 90000);
  extractInFlight += 1;
  try {
    return await callClaudeExtractWithRetry({
      base64,
      mediaType,
      apiKey,
      timeoutMs,
      storeName,
      orgName,
    });
  } catch (lastErr) {
    lastErr.isPdf = pdf;
    const wrapped = new Error(userVisibleExtractError(lastErr));
    wrapped.cause = lastErr;
    wrapped.status = lastErr?.status;
    wrapped.isPdf = pdf;
    throw wrapped;
  } finally {
    extractInFlight = Math.max(0, extractInFlight - 1);
  }
}

export async function inferBulkFormatFromText({ productName, bulkFormat, quantity, totalPrice }) {
  const haystack = [bulkFormat, productName].filter(Boolean).join(" ");
  const { parsePackAndSize } = await import("./sizeExtractorService.js");
  const pack = parsePackAndSize(haystack);
  if (pack?.units_per_case) {
    return {
      case_quantity: null,
      units_per_case: pack.units_per_case,
      bulk_format: pack.size ? `${pack.units_per_case}x${pack.size}` : `${pack.units_per_case}pk`,
    };
  }
  const pair = haystack.match(/(\d+)\s*[xX×/]\s*(\d+)(?!\s*\.?\d*\s*(?:oz|ml|l|lt))/i);
  if (pair) {
    return {
      case_quantity: Number(pair[1]),
      units_per_case: Number(pair[2]),
      bulk_format: `${pair[1]}x${pair[2]}`,
    };
  }
  const casesOnly = haystack.match(/(\d+)\s*[xX×](?!\s*\d)/);
  if (casesOnly) {
    return {
      case_quantity: Number(casesOnly[1]),
      units_per_case: null,
      bulk_format: `${casesOnly[1]}x`,
    };
  }

  const apiKey = getClaudeApiKey();
  if (!isUsableClaudeApiKey(apiKey)) return null;

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: 300,
      messages: [
        {
          role: "user",
          content: `Parse this invoice bulk format and calculate units per case and case quantity. Product: ${productName || ""}. Bulk format: ${bulkFormat || ""}. Quantity: ${quantity ?? ""}. Line total: ${totalPrice ?? ""}. Return JSON only: {"units_per_case":0,"case_quantity":0,"bulk_format":"24x5"}`,
        },
      ],
    }),
  });
  if (!response.ok) return null;
  const payload = await response.json();
  const text = (payload.content || [])
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first === -1 || last === -1) return null;
  try {
    const parsed = JSON.parse(text.slice(first, last + 1));
    const units = Number(parsed.units_per_case);
    if (!Number.isFinite(units) || units <= 0) return null;
    return {
      units_per_case: units,
      case_quantity: Number(parsed.case_quantity) || null,
      bulk_format: parsed.bulk_format || null,
    };
  } catch {
    return null;
  }
}

const PACKAGE_LABEL_PROMPT = `Read the front of this packaged grocery product. Copy the brand, product name, and pack size exactly as printed. Do not invent a barcode. If a GTIN/UPC/EAN is printed as digits, copy those digits into gtin.
Return JSON only:
{"brand":"...","product_name":"...","size":"...","gtin":""}`;

export async function extractPackageLabel({ base64, mediaType = "image/jpeg" } = {}) {
  const apiKey = process.env.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY;
  if (!isUsableApiKey(apiKey)) {
    throw new Error("CLAUDE_API_KEY is required to read a package photo.");
  }
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    signal: AbortSignal.timeout(Number(process.env.CLAUDE_EXTRACT_TIMEOUT_MS || 45000)),
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: 400,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "image",
              source: {
                type: "base64",
                media_type: mediaType && mediaType.startsWith("image/") ? mediaType : "image/jpeg",
                data: base64,
              },
            },
            { type: "text", text: PACKAGE_LABEL_PROMPT },
          ],
        },
      ],
    }),
  });
  if (!response.ok) {
    const err = new Error(`Claude package read failed (${response.status}).`);
    err.status = response.status;
    throw err;
  }
  const payload = await response.json();
  const text = (payload.content || [])
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first === -1 || last === -1) {
    throw new Error("Claude did not return package JSON.");
  }
  const parsed = JSON.parse(text.slice(first, last + 1));
  return {
    brand: String(parsed.brand || "").trim() || null,
    product_name: String(parsed.product_name || parsed.name || "").trim() || null,
    size: String(parsed.size || parsed.pack_size || "").trim() || null,
    gtin: looksLikeBarcode(parsed.gtin || parsed.upc) ? normalizeGtin(parsed.gtin || parsed.upc) : null,
  };
}
