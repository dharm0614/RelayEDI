import { query } from "../lib/db.js";
import { normalizeGtin } from "../lib/gtin.js";
import { AppError } from "../utils/errors.js";

const ELEMENT = "*";
const COMPONENT = ":";

/**
 * Fields an OCR-sourced invoice must carry before we emit an EDI 810.
 *
 * retail_price is omitted on purpose. Store sets own prices. Distributor
 * suggested retail must not overwrite the store price book. (Q1 — whether
 * the back office accepts a third-party ABC file — is still open; this
 * exporter is the 810 path, not ABC.)
 */
export const REQUIRED_EDI_FIELDS = ["upc", "item_name", "quantity", "unit_price"];
export const OCR_EDI_OMITTED_FIELDS = ["retail_price"];

function padRight(value, width) {
  return String(value || "")
    .slice(0, width)
    .padEnd(width, " ");
}

function padLeft(value, width) {
  return String(value ?? "")
    .replace(/\D/g, "")
    .slice(-width)
    .padStart(width, "0");
}

function clean(value, max = 80) {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .replace(/[*:~]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "0.00";
  return n.toFixed(2);
}

/** X12 N2 amount: dollars with implied two decimals. $200.00 -> 20000 */
export function amountN2(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "0";
  return String(Math.round(n * 100));
}

function ccyymmdd(date) {
  if (date instanceof Date && !Number.isNaN(date.getTime())) {
    return date.toISOString().slice(0, 10).replace(/-/g, "");
  }
  const raw = String(date || "");
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}${iso[2]}${iso[3]}`;
  const parsed = raw ? new Date(raw) : new Date();
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10).replace(/-/g, "");
  return new Date().toISOString().slice(0, 10).replace(/-/g, "");
}

function yymmdd(date) {
  return ccyymmdd(date).slice(2);
}

function hhmm(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  return `${String(d.getUTCHours()).padStart(2, "0")}${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

function ediId(value, fallback) {
  const id = clean(value || fallback, 15)
    .replace(/\s+/g, "")
    .toUpperCase();
  return id || fallback;
}

function gtinDigits(item) {
  const candidates = [item?.matched_upc, item?.upc, item?.gtin, item?.sku];
  for (const raw of candidates) {
    const digits = normalizeGtin(raw);
    if (digits.length >= 8 && digits.length <= 14) return digits;
  }
  return "";
}

/**
 * GS1 product/service ID qualifier for IT106 (and later pairs).
 * UP = UPC-A 12, EN = EAN-13, UK = GTIN-14, UA = UPC/EAN case code.
 */
export function productIdQualifier(digits, unit = "CA") {
  const code = String(digits || "");
  if (code.length === 14) return "UK";
  if (code.length === 13) return "EN";
  if (code.length === 12) return unit === "CA" ? "UA" : "UP";
  if (code.length === 8) return "UP";
  return "";
}

function unitCode(item) {
  const uom = String(item.unit_of_measure || item.pack_size || "").toLowerCase();
  if (/\b(each|ea|unit|piece|pc)\b/.test(uom) && !/case/.test(uom)) return "EA";
  return "CA";
}

function lineQuantity(item) {
  const qty = Number(item.case_quantity ?? item.quantity_of_cases ?? item.quantity);
  return Number.isFinite(qty) && qty > 0 ? String(qty) : "1";
}

function linePrice(item) {
  return money(item.case_cost ?? item.unit_price ?? 0);
}

function lineExtension(item) {
  const explicit = Number(item.extended_price ?? item.total_price);
  if (Number.isFinite(explicit) && explicit !== 0) return explicit;
  return Number(lineQuantity(item)) * Number(item.case_cost ?? item.unit_price ?? 0);
}

function lineName(item) {
  return clean(item.item_name || item.product_name || "Invoice line", 80);
}

function vendorSku(item, gtin) {
  const sku = clean(item?.sku, 48);
  if (!sku) return "";
  const skuDigits = normalizeGtin(sku);
  if (gtin && skuDigits === gtin) return "";
  if (skuDigits.length >= 8 && skuDigits.length <= 14 && skuDigits === sku.replace(/\D/g, "")) return "";
  return sku;
}

function netDays(terms) {
  const match = String(terms || "").match(/\bnet\s*(\d{1,3})\b/i);
  return match ? match[1] : "";
}

function usageIndicator(options = {}) {
  const raw = options.usage ?? process.env.EDI_USAGE_INDICATOR;
  if (raw != null && String(raw).trim() !== "") {
    return String(raw).trim().toUpperCase().startsWith("P") ? "P" : "T";
  }
  return process.env.NODE_ENV === "production" ? "P" : "T";
}

function invoiceTotal(invoice, items) {
  if (invoice.total_amount != null && Number.isFinite(Number(invoice.total_amount))) {
    return Number(invoice.total_amount);
  }
  const lines = items.reduce((sum, item) => sum + lineExtension(item), 0);
  const tax = Number(invoice.tax_amount) || 0;
  return lines + tax;
}

function seg(tag, ...elements) {
  const parts = elements.map((value) => clean(value, 80));
  while (parts.length && parts[parts.length - 1] === "") parts.pop();
  return `${tag}${ELEMENT}${parts.join(ELEMENT)}`;
}

function isaSegment({ sender, receiver, date, time, control, usage }) {
  return [
    "ISA",
    "00",
    "          ",
    "00",
    "          ",
    "ZZ",
    padRight(sender, 15),
    "ZZ",
    padRight(receiver, 15),
    date,
    time,
    "U",
    "00401",
    padLeft(control, 9),
    "0",
    usage,
    COMPONENT,
  ].join(ELEMENT);
}

function joinEdi(segments) {
  return segments.map((line) => `${line}~`).join("\r\n") + "\r\n";
}

function it1Loop(item, lineNumber) {
  const unit = unitCode(item);
  const gtin = gtinDigits(item);
  const qualifier = productIdQualifier(gtin, unit);
  const sku = vendorSku(item, gtin);
  const elements = [String(lineNumber), lineQuantity(item), unit, linePrice(item), ""];
  if (qualifier && gtin) {
    elements.push(qualifier, gtin);
  }
  if (sku) {
    elements.push("VN", sku);
  }
  return [seg("IT1", ...elements), seg("PID", "F", "", "", "", lineName(item))];
}

/**
 * ANSI ASC X12 4010 810 Invoice for grocery / convenience POS (Modisoft, Cloud Retailer, RITE).
 *
 * BIG01 invoice date, BIG02 invoice number, BIG04 PO
 * N1 SU / BT / ST
 * IT1 qty / CA|EA / unit price, skip IT105, then qualifier+GTIN (UA/UP/EN/UK) and optional VN
 * PID*F****description
 * TDS01 N2 (cents, no decimal)
 */
export function buildEdi810({ invoice = {}, items = [], store = {} } = {}, options = {}) {
  const now = options.now instanceof Date ? options.now : new Date();
  const sender = ediId(options.sender || process.env.EDI_SENDER_ID, "INVOICEOCR");
  const receiver = ediId(options.receiver || process.env.EDI_RECEIVER_ID, "MODISOFT");
  const usage = usageIndicator(options);
  const control = padLeft(options.controlNumber || invoice.id || 1, 9);
  const groupControl = String(Number(control) || 1);
  const stControl = "0001";
  const invoiceNumber = clean(invoice.invoice_number || invoice.id, 22) || String(invoice.id || "1");
  const invoiceDate = ccyymmdd(invoice.invoice_date || now);
  const poNumber = clean(invoice.po_number, 22);
  const supplierName = clean(invoice.supplier_name || invoice.supplier || "Supplier", 60);
  const storeName = clean(store.name || invoice.store_name || "Store", 60);
  const supplierAddress = clean(invoice.supplier_address, 55);
  const storeAddress = clean(store.address || invoice.store_address, 55);
  const termsDays = netDays(invoice.payment_terms);
  const total = invoiceTotal(invoice, items);

  const stBody = [];
  stBody.push(seg("ST", "810", stControl));
  stBody.push(poNumber ? seg("BIG", invoiceDate, invoiceNumber, "", poNumber) : seg("BIG", invoiceDate, invoiceNumber));
  if (poNumber) stBody.push(seg("REF", "PO", poNumber));
  stBody.push(seg("N1", "SU", supplierName));
  if (supplierAddress) stBody.push(seg("N3", supplierAddress));
  stBody.push(seg("N1", "BT", storeName));
  if (storeAddress) stBody.push(seg("N3", storeAddress));
  stBody.push(seg("N1", "ST", storeName));
  if (storeAddress) stBody.push(seg("N3", storeAddress));
  stBody.push(seg("DTM", "003", invoiceDate));
  if (termsDays) stBody.push(seg("ITD", "01", "3", "", "", "", "", termsDays));

  let lineCount = 0;
  let qtyHash = 0;
  for (const item of items) {
    lineCount += 1;
    qtyHash += Number(lineQuantity(item)) || 0;
    stBody.push(...it1Loop(item, lineCount));
  }

  stBody.push(seg("TDS", amountN2(total)));
  stBody.push(seg("CTT", String(lineCount), String(qtyHash)));
  stBody.push(seg("SE", String(stBody.length + 1), stControl));

  return joinEdi([
    isaSegment({
      sender,
      receiver,
      date: yymmdd(now),
      time: hhmm(now),
      control,
      usage,
    }),
    seg("GS", "IN", sender, receiver, ccyymmdd(now), hhmm(now), groupControl, "X", "004010"),
    ...stBody,
    seg("GE", "1", groupControl),
    seg("IEA", "1", padLeft(control, 9)),
  ]);
}

export function ediFilename(invoice) {
  const number = clean(invoice?.invoice_number || invoice?.id || "invoice", 40).replace(/\s+/g, "-");
  return `invoice-${number || invoice?.id}.edi`;
}

export async function generateEDI810(invoiceId, options = {}) {
  const id = Number(invoiceId);
  if (!Number.isInteger(id) || id < 1) throw new AppError("Invoice not found.", 404);
  const invoice = (
    await query(
      `SELECT i.*, s.name AS store_name, s.address AS store_address, s.phone AS store_phone
       FROM invoices i
       JOIN stores s ON s.id = i.store_id
       WHERE i.id = $1`,
      [id]
    )
  ).rows[0];
  if (!invoice) throw new AppError("Invoice not found.", 404);
  if (options.storeId && Number(invoice.store_id) !== Number(options.storeId)) {
    throw new AppError("Invoice not found.", 404);
  }
  const items = (await query(`SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id`, [id])).rows;
  return {
    invoice,
    items,
    filename: ediFilename(invoice),
    edi: buildEdi810(
      {
        invoice,
        items,
        store: { name: invoice.store_name, address: invoice.store_address },
      },
      { ...options, controlNumber: invoice.id }
    ),
  };
}
