/**
 * The one invoice model every parser produces and every exporter consumes.
 *
 * Parsers know what an invoice image or a fixed-width record looks like.
 * Exporters know what a column position is. Neither knows about the other, and
 * this module knows about neither.
 *
 * The pack invariant is enforced here rather than checked later because
 * "$12.00 x 1 case of 10" and "$1.20 x 10 units" extend to the same money: the
 * invoice total reconciles under either reading, so a swap is invisible at the
 * document level while silently corrupting the shelf price book.
 */
import { abs, dec, format, mul, sub } from "./decimal.js";
import { gtinCheckDigit, isValidGtin, normalizeGtin } from "../lib/gtin.js";

export class InvariantError extends Error {
  constructor(message, detail = {}) {
    super(message);
    this.name = "InvariantError";
    this.detail = detail;
  }
}

/** Cost tolerance scales with the pack: half a cent per sellable unit. */
const UNIT_TOLERANCE = dec("0.005");

export class LineItem {
  constructor(fields) {
    const {
      upc,
      description,
      vendor_item_no = "",
      pack_size,
      unit_cost,
      case_cost,
      qty_cases,
      retail_price = null,
      uom = "",
      dept_code = null,
      source_line = null,
      description_truncated = false,
    } = fields;

    this.upc = normalizeGtin(upc);
    this.description = String(description ?? "");
    this.vendor_item_no = String(vendor_item_no ?? "");
    this.pack_size = dec(pack_size);
    this.unit_cost = dec(unit_cost);
    this.case_cost = dec(case_cost);
    this.qty_cases = dec(qty_cases);
    this.retail_price = retail_price == null ? null : dec(retail_price);
    this.uom = String(uom ?? "").toUpperCase();
    this.dept_code = dept_code == null ? null : String(dept_code);
    this.source_line = source_line;
    this.description_truncated = Boolean(description_truncated);

    this.#assertInvariant();
    Object.freeze(this);
  }

  #assertInvariant() {
    if (this.pack_size <= 0n) {
      throw new InvariantError("pack_size must be positive", { upc: this.upc, pack_size: format(this.pack_size, 1) });
    }
    const derived = mul(this.unit_cost, this.pack_size);
    const drift = abs(sub(this.case_cost, derived));
    const allowed = mul(UNIT_TOLERANCE, this.pack_size);
    if (drift > allowed) {
      throw new InvariantError("case_cost does not equal unit_cost * pack_size", {
        upc: this.upc,
        description: this.description,
        case_cost: format(this.case_cost),
        unit_cost: format(this.unit_cost, 4),
        pack_size: format(this.pack_size, 1),
        derived: format(derived),
        drift: format(drift, 4),
      });
    }
  }

  get extended() {
    return mul(this.case_cost, this.qty_cases);
  }

  /** 11-digit body the ABC layout carries; the model always keeps 12. */
  get upcBody() {
    return this.upc.length === 12 ? this.upc.slice(0, 11) : this.upc;
  }

  toJSON() {
    return {
      upc: this.upc,
      description: this.description,
      vendor_item_no: this.vendor_item_no,
      pack_size: format(this.pack_size, 1),
      unit_cost: format(this.unit_cost, 4),
      case_cost: format(this.case_cost),
      qty_cases: format(this.qty_cases, 0),
      retail_price: this.retail_price == null ? null : format(this.retail_price),
      uom: this.uom,
      dept_code: this.dept_code,
      extended: format(this.extended),
    };
  }
}

/**
 * Build a LineItem when only one of case_cost / unit_cost is known.
 * Deriving the other here keeps the derivation in one auditable place instead
 * of scattered through parsers, and records which side was authoritative.
 */
export function lineItemFrom(fields) {
  const pack = dec(fields.pack_size);
  if (pack <= 0n) throw new InvariantError("pack_size must be positive", { upc: fields.upc });
  const hasCase = fields.case_cost != null && fields.case_cost !== "";
  const hasUnit = fields.unit_cost != null && fields.unit_cost !== "";
  if (!hasCase && !hasUnit) throw new InvariantError("need case_cost or unit_cost", { upc: fields.upc });

  const case_cost = hasCase ? dec(fields.case_cost) : (dec(fields.unit_cost) * pack) / 10n ** 6n;
  const unit_cost = hasUnit ? dec(fields.unit_cost) : (case_cost * 10n ** 6n) / pack;
  return new LineItem({
    ...fields,
    case_cost,
    unit_cost,
    cost_basis: hasCase ? "case" : "unit",
  });
}

export class Charge {
  constructor({ description, amount }) {
    this.description = String(description ?? "").trim();
    this.amount = dec(amount);
    Object.freeze(this);
  }
  toJSON() {
    return { description: this.description, amount: format(this.amount) };
  }
}

export class CanonicalInvoice {
  constructor({
    invoice_number,
    invoice_date,
    vendor_name = "",
    store_ref = "",
    stated_total = null,
    lines = [],
    charges = [],
    source = "",
    source_tier = null,
    // Cols 15-17 of the A record. A reader may ignore an unknown field; a
    // writer may not, so the raw value rides along untouched.
    header_filler = "",
  }) {
    this.invoice_number = String(invoice_number ?? "").trim();
    this.invoice_date = invoice_date ?? null;
    this.vendor_name = String(vendor_name ?? "").trim();
    this.store_ref = String(store_ref ?? "").trim();
    this.stated_total = stated_total == null ? null : dec(stated_total);
    this.lines = [...lines];
    this.charges = [...charges];
    this.source = source;
    this.source_tier = source_tier;
    this.header_filler = header_filler;
  }

  get lineTotal() {
    return this.lines.reduce((sum, line) => sum + line.extended, 0n);
  }

  get chargeTotal() {
    return this.charges.reduce((sum, charge) => sum + charge.amount, 0n);
  }

  get computedTotal() {
    return this.lineTotal + this.chargeTotal;
  }

  toJSON() {
    return {
      invoice_number: this.invoice_number,
      invoice_date: this.invoice_date,
      vendor_name: this.vendor_name,
      store_ref: this.store_ref,
      stated_total: this.stated_total == null ? null : format(this.stated_total),
      computed_total: format(this.computedTotal),
      lines: this.lines.map((line) => line.toJSON()),
      charges: this.charges.map((charge) => charge.toJSON()),
      source: this.source,
    };
  }
}

export { gtinCheckDigit, isValidGtin };
