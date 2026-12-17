/**
 * Runs before any file is emitted. Produces a structured report, not a boolean,
 * so a caller can show an operator exactly which lines blocked the export.
 */
import { abs, dec, format, mul, sub } from "./decimal.js";
import { isValidGtin } from "../lib/gtin.js";
import { isOcrSource, requiredLineFieldsFor } from "../parsers/abcSerializer.js";

const UNIT_TOLERANCE = dec("0.005");

function issue(code, message, detail = {}) {
  return { code, message, ...detail };
}

export function validateInvoice(invoice, { profile = null } = {}) {
  const errors = [];
  const warnings = [];

  if (invoice.stated_total != null) {
    const drift = sub(invoice.computedTotal, invoice.stated_total);
    if (drift !== 0n) {
      errors.push(
        issue("total_mismatch", "Line extensions plus charges do not equal the stated invoice total.", {
          stated: format(invoice.stated_total),
          computed: format(invoice.computedTotal),
          drift: format(drift),
        })
      );
    }
  } else {
    warnings.push(issue("total_absent", "Invoice carries no stated total to reconcile against."));
  }

  invoice.lines.forEach((line, index) => {
    const where = { line: index + 1, upc: line.upc, description: line.description };

    const derived = mul(line.unit_cost, line.pack_size);
    const drift = abs(sub(line.case_cost, derived));
    if (drift > mul(UNIT_TOLERANCE, line.pack_size)) {
      errors.push(
        issue("pack_invariant", "case_cost does not equal unit_cost x pack_size.", {
          ...where,
          case_cost: format(line.case_cost),
          unit_cost: format(line.unit_cost, 4),
          pack_size: format(line.pack_size, 1),
        })
      );
    }

    if (!isValidGtin(line.upc)) {
      errors.push(issue("bad_check_digit", "UPC fails the GS1 mod-10 check digit.", where));
    }

    const required = requiredLineFieldsFor(invoice);
    const deptRequiresRetail = required.includes("retail_price") && line.dept_code != null && /[1-9]/.test(line.dept_code);
    // Skip retail_missing when source !== "abc". Store sets own prices;
    // distributor suggested retail must not overwrite the price book.
    if (!isOcrSource(invoice) && deptRequiresRetail && line.retail_price == null) {
      errors.push(
        issue("retail_missing", "Line has a non-zero department code but no retail price.", {
          ...where,
          dept_code: line.dept_code,
        })
      );
    }
    if (!isOcrSource(invoice) && line.retail_price != null && line.retail_price === 0n) {
      errors.push(issue("retail_zero", "Retail price is zero; absent and free are different.", where));
    }

    if (/[^\x20-\x7E]/.test(`${line.description}${line.uom}${line.vendor_item_no}`)) {
      errors.push(issue("non_ascii", "Non-ASCII characters cannot enter a fixed-width file.", where));
    }

    if (line.description_truncated) {
      warnings.push(issue("description_truncated", "Description was truncated to the field width.", where));
    }

    if (profile) {
      if (profile.uom_vocabulary?.length && line.uom && !profile.uom_vocabulary.includes(line.uom)) {
        warnings.push(issue("uom_unknown", "Unit of measure is outside the vendor profile vocabulary.", { ...where, uom: line.uom }));
      }
      for (const field of profile.unvalidated_fields || []) {
        if (line.inferred?.[field]) {
          errors.push(
            issue("inferred_unvalidated_field", "Field is marked unvalidated in the profile and was inferred rather than read.", {
              ...where,
              field,
            })
          );
        }
      }
    }
  });

  return {
    ok: errors.length === 0,
    invoice_number: invoice.invoice_number,
    line_count: invoice.lines.length,
    charge_count: invoice.charges.length,
    stated_total: invoice.stated_total == null ? null : format(invoice.stated_total),
    computed_total: format(invoice.computedTotal),
    errors,
    warnings,
  };
}

export function assertExportable(invoice, options) {
  const report = validateInvoice(invoice, options);
  if (!report.ok) {
    const error = new Error(`Invoice ${invoice.invoice_number} failed validation: ${report.errors[0].message}`);
    error.report = report;
    throw error;
  }
  return report;
}
