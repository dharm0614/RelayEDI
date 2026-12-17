/**
 * ABC fixed-width export — the format convenience-store back offices actually
 * ingest (Modisoft/PDI price-book import), as opposed to X12 810.
 *
 * Reverse-engineered from a live multi-vendor store file (DSD / Pepsi / Choice).
 * Layout, per that file:
 *
 *   A record (39 chars): header, one per vendor
 *     1      type "A"
 *     2-7    vendor tag (6)
 *     8-14   invoice number (7)
 *     15-17  filler (3, spaces)
 *     18-23  invoice date MMDDYY (6)
 *     24-33  invoice total, implied 2 decimals, signed (10)
 *     34-39  store reference (6)
 *
 *   B record (76 chars): one per line
 *     1      type "B"
 *     2-12   UPC body, check digit stripped (11)
 *     13-37  description (25)
 *     38-43  vendor item number (6)
 *     44-49  case cost, implied 2 decimals (6)
 *     50-51  unit of measure (2, blank in this profile)
 *     52-58  units per case, implied 1 decimal (7)
 *     59-62  quantity of cases (4)
 *     63-67  suggested retail, implied 2 decimals; 00000 = not present on invoice (5)
 *     68-70  department code (3)
 *     71-76  vendor item number, repeated (6)
 *
 * The vendor total reconciles to the sum of (case cost x qty) across its B rows.
 */
import { query } from "../lib/db.js";
import { AppError } from "../utils/errors.js";

const EOL = "\r\n";

function padRight(value, width) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").slice(0, width).padEnd(width, " ");
}

function digits(value) {
  return String(value ?? "").replace(/\D/g, "");
}

/** Zero-padded fixed-width integer string. */
function numField(value, width) {
  const n = Math.round(Number(value) || 0);
  const neg = n < 0;
  let s = String(Math.abs(n));
  if (s.length > width) s = s.slice(-width);
  s = s.padStart(width, "0");
  // Trailing-minus convention seen in the vendor file for credits.
  if (neg) s = s.slice(0, width - 1) + "-";
  return s;
}

/** Amount with implied decimals, e.g. $44.20 @2 -> "004420". */
function impliedField(amount, decimals, width) {
  const cents = Math.round((Number(amount) || 0) * 10 ** decimals);
  return numField(cents, width);
}

/** UPC-A body: first 11 digits (check digit dropped). */
export function upcBody(upc) {
  const d = digits(upc);
  if (!d) return "".padStart(11, "0");
  if (d.length >= 12) return d.slice(0, 11);
  if (d.length === 11) return d;
  return d.padStart(11, "0");
}

function mmddyy(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "000000";
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const yy = String(d.getUTCFullYear()).slice(-2);
  return `${mm}${dd}${yy}`;
}

function vendorTagFrom(invoice, override) {
  const raw = override || invoice.abc_vendor_tag || invoice.supplier || invoice.supplier_name || "VENDOR";
  return padRight(String(raw).toUpperCase().replace(/[^A-Z0-9]/g, ""), 6);
}

function lineQty(item) {
  const q = Number(item.quantity_of_cases ?? item.case_quantity ?? item.quantity);
  return Number.isFinite(q) && q !== 0 ? q : 1;
}

function lineCost(item) {
  const c = Number(item.case_cost ?? item.unit_price);
  return Number.isFinite(c) ? c : 0;
}

function lineUnitsPerCase(item) {
  const n = Number(item.units_per_case ?? item.expected_units_per_case);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

function lineSuggestedRetail(item) {
  const n = Number(item.suggested_retail_price ?? item.unit_retail ?? item.retail_price);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function vendorItemNo(item) {
  const d = digits(item.sku);
  return d ? d.slice(-6).padStart(6, "0") : "000000";
}

/**
 * Build the ABC file for a single invoice (one A header + its B rows).
 * options: { vendorTag, storeRef ("000001"), dept ("001") }
 */
export function buildAbcFile({ invoice = {}, items = [] } = {}, options = {}) {
  const defaultDept = String(options.dept || "001").replace(/\D/g, "").padStart(3, "0").slice(0, 3);
  const storeRef = digits(options.storeRef || invoice.store_ref || "1").padStart(6, "0").slice(-6);
  const vendor = vendorTagFrom(invoice, options.vendorTag);
  const invoiceNo = padRight(digits(invoice.invoice_number) || digits(invoice.id), 7);

  const bRecords = [];
  let totalCents = 0;
  for (const item of items) {
    const qty = lineQty(item);
    const cost = lineCost(item);
    totalCents += Math.round(cost * 100) * qty;
    const vin = vendorItemNo(item);
    const dept = String(item.dept_code || defaultDept).replace(/\D/g, "").padStart(3, "0").slice(0, 3);
    const rec =
      "B" +
      upcBody(item.matched_upc || item.upc || item.barcode) + // 2-12
      padRight((item.item_name || item.product_name || "").toUpperCase(), 25) + // 13-37
      vin + // 38-43
      impliedField(cost, 2, 6) + // 44-49 case cost
      "  " + // 50-51 uom (blank in this profile)
      impliedField(lineUnitsPerCase(item), 1, 7) + // 52-58 units per case (12 -> 0000120)
      numField(qty, 4) + // 59-62 qty
      impliedField(lineSuggestedRetail(item), 2, 5) + // 63-67 retail only when present on invoice
      dept + // 68-70
      vin; // 71-76 vendor item number repeated
    bRecords.push(rec);
  }

  const aRecord =
    "A" +
    vendor + // 2-7
    invoiceNo + // 8-14
    "   " + // 15-17 filler
    mmddyy(invoice.invoice_date || invoice.created_at || new Date()) + // 18-23
    impliedField(totalCents / 100, 2, 10) + // 24-33 total
    storeRef; // 34-39

  return [aRecord, ...bRecords].join(EOL) + EOL;
}

export function abcFilename(invoice) {
  const n = digits(invoice?.invoice_number || invoice?.id || "invoice") || "invoice";
  return `invoice-${n}.abc`;
}

export async function generateAbcExport(invoiceId, options = {}) {
  const id = Number(invoiceId);
  if (!Number.isInteger(id) || id < 1) throw new AppError("Invoice not found.", 404);
  const invoice = (
    await query(
      `SELECT i.*, s.name AS store_name FROM invoices i JOIN stores s ON s.id = i.store_id WHERE i.id = $1`,
      [id]
    )
  ).rows[0];
  if (!invoice) throw new AppError("Invoice not found.", 404);
  if (options.storeId && Number(invoice.store_id) !== Number(options.storeId)) {
    throw new AppError("Invoice not found.", 404);
  }
  const items = (await query(`SELECT * FROM invoice_items WHERE invoice_id = $1 ORDER BY id`, [id])).rows;
  return { invoice, items, filename: abcFilename(invoice), abc: buildAbcFile({ invoice, items }, options) };
}
