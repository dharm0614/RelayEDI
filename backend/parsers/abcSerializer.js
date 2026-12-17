/**
 * Serialize the canonical model back to ABC fixed-width records.
 *
 * This exists to make the round-trip test possible. Round-tripping is the only
 * check that exercises the columns the total reconciliation cannot reach --
 * unit of measure, units per case, retail, department flags, and the unknown
 * field at cols 15-17 -- because those never enter the money.
 *
 * It is deliberately NOT wired to any route, job, or download. Whether the back
 * office accepts a third-party ABC file is unanswered, and shipping an export
 * path before that is answered would be shipping a guess.
 */
import { fromImplied, toImplied } from "../core/decimal.js";
import { loadProfile } from "./abcReader.js";

const EOL = "\r\n";

/**
 * Fields a line must carry before the exporter will emit it, by source.
 *
 * retail_price is required on a vendor ABC file (as a price, or as the
 * absence pair 00000/dept 000). It is not required for OCR-sourced invoices:
 * the store sets its own shelf prices and does not want distributor suggested
 * retail written into the price book. That is a decision, not an accident of
 * OCR never capturing the field.
 *
 * Q1 (whether the back office accepts a third-party ABC file) is still open,
 * so this list is not wired to a route.
 */
export const REQUIRED_LINE_FIELDS = {
  abc: ["upc", "description", "vendor_item_no", "case_cost", "uom", "pack_size", "qty_cases", "retail_price", "dept_code"],
  ocr: ["upc", "description", "vendor_item_no", "case_cost", "uom", "pack_size", "qty_cases"],
};

/** Vendor ABC is source "abc"; every other parse path is OCR-sourced. */
export function requiredLineFieldsFor(invoice) {
  return invoice?.source === "abc" ? REQUIRED_LINE_FIELDS.abc : REQUIRED_LINE_FIELDS.ocr;
}

export function isOcrSource(invoice) {
  return invoice?.source !== "abc";
}

function padText(value, width, { truncate = true } = {}) {
  const text = String(value ?? "");
  if (text.length > width && !truncate) {
    throw new RangeError(`text "${text}" exceeds width ${width}`);
  }
  return text.slice(0, width).padEnd(width, " ");
}

/** Numeric identifiers are zero padded; anything non-numeric keeps text rules. */
function padId(value, width) {
  const text = String(value ?? "").trim();
  if (text.length > width) throw new RangeError(`identifier "${text}" exceeds width ${width}`);
  return /^\d*$/.test(text) ? text.padStart(width, "0") : text.padEnd(width, " ");
}

function place(parts, spec, text) {
  if (text.length !== spec.width) {
    throw new RangeError(`field at col ${spec.start} produced ${text.length} chars, expected ${spec.width}`);
  }
  parts.push({ start: spec.start, text });
}

function assemble(parts, width) {
  const buffer = Array(width).fill(" ");
  for (const { start, text } of parts) {
    for (let i = 0; i < text.length; i += 1) buffer[start - 1 + i] = text[i];
  }
  const record = buffer.join("");
  if (record.length !== width) throw new RangeError(`record is ${record.length} chars, expected ${width}`);
  return record;
}

function mmddyy(iso) {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new RangeError(`cannot format invoice date ${JSON.stringify(iso)} as MMDDYY`);
  return `${m[2]}${m[3]}${m[1].slice(2)}`;
}

export function serializeHeader(invoice, profile) {
  const spec = profile.layout.A;
  const parts = [];
  place(parts, spec.record_type, "A");
  place(parts, spec.vendor_name, padText(invoice.vendor_name, spec.vendor_name.width));
  place(parts, spec.invoice_number, padId(invoice.invoice_number, spec.invoice_number.width));
  place(parts, spec.unknown_15_17, padText(invoice.header_filler, spec.unknown_15_17.width));
  place(parts, spec.invoice_date, mmddyy(invoice.invoice_date));
  place(
    parts,
    spec.invoice_total,
    toImplied(invoice.stated_total ?? invoice.computedTotal, spec.invoice_total.implied_decimals, spec.invoice_total.width)
  );
  place(parts, spec.store_ref, padId(invoice.store_ref, spec.store_ref.width));
  return assemble(parts, profile.record_widths.A);
}

export function serializeLine(line, profile) {
  const spec = profile.layout.B;
  const parts = [];
  place(parts, spec.record_type, "B");
  place(parts, spec.upc_body, padId(line.upcBody, spec.upc_body.width));
  place(parts, spec.description, padText(line.description, spec.description.width));
  place(parts, spec.vendor_item_no, padId(line.vendor_item_no, spec.vendor_item_no.width));
  place(parts, spec.case_cost, toImplied(line.case_cost, spec.case_cost.implied_decimals, spec.case_cost.width));
  place(parts, spec.uom, padText(line.uom, spec.uom.width));
  place(parts, spec.pack_size, toImplied(line.pack_size, spec.pack_size.implied_decimals, spec.pack_size.width));
  place(parts, spec.qty_cases, toImplied(line.qty_cases, spec.qty_cases.implied_decimals, spec.qty_cases.width));
  // Vendor absence encoding is a pair, verified on both invoices in the
  // fixture: retail 00000 with dept 000, never 00000 with 001 or 010.
  // 1000001: the 9 lines with retail 00000 are exactly the 9 with dept 000.
  // 1000003: no absent-retail lines (all four carry $4.00 / dept 001); zero
  // contradictions. Writing 00000 while leaving dept 001 or 010 is a
  // combination the vendor never emits. This writer fills retail zeros only
  // when dept is already 000; it will not invent the pair for OCR lines
  // (retail is not required on OCR-sourced invoices — see REQUIRED_LINE_FIELDS).
  const dept = line.dept_code ?? "";
  if (line.retail_price == null && /[1-9]/.test(dept)) {
    throw new RangeError(
      "absent retail is encoded as 00000 with dept 000; refusing 00000 with a non-zero department"
    );
  }
  place(
    parts,
    spec.retail_price,
    toImplied(line.retail_price ?? 0n, spec.retail_price.implied_decimals, spec.retail_price.width)
  );
  place(parts, spec.dept_code, padText(dept, spec.dept_code.width));
  return assemble(parts, profile.record_widths.B);
}

export function serializeCharge(charge, profile) {
  const spec = profile.layout.C;
  const parts = [];
  place(parts, spec.record_type, spec.record_type.literal);
  place(parts, spec.description, padText(charge.description, spec.description.width));
  place(parts, spec.amount, toImplied(charge.amount, spec.amount.implied_decimals, spec.amount.width));
  return assemble(parts, profile.record_widths.C);
}

export function serializeAbc(invoices, { profile = loadProfile(), eol = EOL } = {}) {
  const out = [];
  for (const invoice of invoices) {
    out.push(serializeHeader(invoice, profile));
    for (const line of invoice.lines) out.push(serializeLine(line, profile));
    for (const charge of invoice.charges) out.push(serializeCharge(charge, profile));
  }
  return out.map((record) => record + eol).join("");
}

export { fromImplied };
