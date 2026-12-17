/**
 * Parse a vendor-supplied ABC file into the canonical model.
 *
 * The reader matters as much as any writer: it turns a file the store already
 * receives into ground truth we can diff OCR output against, and it lets the
 * product ingest an existing vendor EDI instead of re-reading a photo of it.
 *
 * The format is shared across c-store back offices (Series2K, PDI C-Store
 * Essentials, CStorePro, Petrosoft). It is not vendor proprietary, so nothing
 * here is named for a vendor; vendor specifics live in profiles/.
 */
import fs from "fs";
import { fromImplied, format } from "../core/decimal.js";
import { CanonicalInvoice, Charge, lineItemFrom } from "../core/canonicalInvoice.js";
import { gtinCheckDigit, normalizeGtin } from "../lib/gtin.js";

const DEFAULT_PROFILE = new URL("../profiles/cmark.json", import.meta.url);

export function loadProfile(pathOrUrl = DEFAULT_PROFILE) {
  return JSON.parse(fs.readFileSync(pathOrUrl, "utf8"));
}

/** Fixed-width slice using 1-indexed start plus width, as the layout docs state it. */
function at(record, spec) {
  return record.slice(spec.start - 1, spec.start - 1 + spec.width);
}

/** The ABC body omits the check digit. Recompute it so the model holds 12 digits. */
export function upcFromBody(body) {
  const digits = String(body || "").replace(/\D/g, "");
  if (digits.length === 11) return `${digits}${gtinCheckDigit(digits)}`;
  return normalizeGtin(digits);
}

function parseMMDDYY(text) {
  const t = String(text || "").replace(/\D/g, "");
  if (t.length !== 6) return null;
  const mm = Number(t.slice(0, 2));
  const dd = Number(t.slice(2, 4));
  const yy = Number(t.slice(4, 6));
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  const year = yy >= 70 ? 1900 + yy : 2000 + yy;
  return `${year}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

function signedImplied(text, decimals) {
  return fromImplied(text, decimals);
}

export function parseAbc(text, { profile = loadProfile() } = {}) {
  const layout = profile.layout;
  const invoices = [];
  let current = null;
  const problems = [];

  const lines = String(text || "").split(/\r?\n/);
  lines.forEach((raw, index) => {
    const record = raw.replace(/\s+$/, "");
    if (!record.trim()) return;
    const lineNo = index + 1;
    const type = record[0];

    if (type === "A") {
      const spec = layout.A;
      if (record.length < profile.record_widths.A) {
        problems.push({ line: lineNo, code: "short_record", expected: profile.record_widths.A, got: record.length });
      }
      current = new CanonicalInvoice({
        invoice_number: at(record, spec.invoice_number).trim(),
        invoice_date: parseMMDDYY(at(record, spec.invoice_date)),
        vendor_name: at(record, spec.vendor_name).trim(),
        store_ref: at(record, spec.store_ref).trim(),
        stated_total: signedImplied(at(record, spec.invoice_total), spec.invoice_total.implied_decimals),
        source: "abc",
        source_tier: 1,
        header_filler: at(record, spec.unknown_15_17),
      });
      invoices.push(current);
      return;
    }

    if (type === "B") {
      if (!current) {
        problems.push({ line: lineNo, code: "detail_before_header" });
        return;
      }
      const spec = layout.B;
      if (record.length !== profile.record_widths.B) {
        problems.push({ line: lineNo, code: "width_mismatch", expected: profile.record_widths.B, got: record.length });
      }
      const body = at(record, spec.upc_body);
      const description = at(record, spec.description).replace(/\s+$/, "");
      const packRaw = at(record, spec.pack_size);
      const retailRaw = at(record, spec.retail_price);
      const retail = signedImplied(retailRaw, spec.retail_price.implied_decimals);
      const dept = at(record, spec.dept_code);

      try {
        current.lines.push(
          lineItemFrom({
            upc: upcFromBody(body),
            description,
            vendor_item_no: at(record, spec.vendor_item_no).trim(),
            pack_size: format(fromImplied(packRaw, spec.pack_size.implied_decimals), 1),
            case_cost: format(signedImplied(at(record, spec.case_cost), spec.case_cost.implied_decimals)),
            qty_cases: format(fromImplied(at(record, spec.qty_cases), spec.qty_cases.implied_decimals), 0),
            // Absent and free are different: department 000 means no suggested retail.
            retail_price: retail === 0n ? null : format(retail),
            uom: at(record, spec.uom).trim(),
            dept_code: dept,
            source_line: lineNo,
            description_truncated: description.length === spec.description.width,
          })
        );
      } catch (err) {
        problems.push({ line: lineNo, code: "line_rejected", message: err.message, detail: err.detail });
      }
      return;
    }

    if (record.startsWith(layout.C.record_type.literal)) {
      if (!current) {
        problems.push({ line: lineNo, code: "charge_before_header" });
        return;
      }
      const spec = layout.C;
      current.charges.push(
        new Charge({
          description: at(record, spec.description).replace(/\s+$/, ""),
          amount: format(signedImplied(at(record, spec.amount), spec.amount.implied_decimals)),
        })
      );
      return;
    }

    problems.push({ line: lineNo, code: "unknown_record_type", type });
  });

  return { invoices, problems, profile: profile.profile };
}

export function parseAbcFile(path, options) {
  return parseAbc(fs.readFileSync(path, "utf8"), options);
}
