import { extractSize } from "./sizeExtractorService.js";
import { userVisibleExtractError } from "../utils/extractErrors.js";

function money(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function pricingDisplay(item) {
  const cases = Number(item.case_quantity ?? item.quantity_of_cases ?? item.quantity) || 1;
  const units = Number(item.units_per_case) || 1;
  const total = Number(item.total_units) || cases * units;
  const perUnit = Number(item.per_unit_price);
  const shown = Number.isFinite(perUnit) ? String(Number(perUnit.toFixed(4))) : "0";
  return `${cases} cases × ${units} units/case = ${total} total @ $${shown}/unit`;
}

export function publicItem(item) {
  if (!item) return item;
  const cases = money(item.case_quantity ?? item.quantity_of_cases ?? item.quantity) || 1;
  const unitsPerCase = Number(item.units_per_case) > 0 ? Number(item.units_per_case) : 1;
  let caseCost = money(item.case_cost ?? item.unit_price);
  let perUnit = Number(item.per_unit_price);
  const extended = money(item.extended_price ?? item.total_price);
  if ((!Number.isFinite(perUnit) || perUnit === 0) && caseCost) {
    perUnit = Number((caseCost / unitsPerCase).toFixed(4));
  }
  if ((!Number.isFinite(perUnit) || perUnit === 0) && extended && cases) {
    perUnit = Number((extended / (unitsPerCase * cases)).toFixed(4));
    if (!caseCost) caseCost = Number((extended / cases).toFixed(2));
  }
  const productSize = item.product_size || extractSize(item.item_name || item.product_name) || null;
  const rawCandidates = Array.isArray(item.match_candidates)
    ? item.match_candidates
    : Array.isArray(item.candidates)
      ? item.candidates
      : [];
  const presented = {
    id: item.id,
    product_name: item.item_name || item.product_name,
    item_name: item.item_name,
    product_size: productSize,
    sku: item.sku || null,
    matched_upc: item.matched_upc || item.match?.upc || null,
    category: item.category || null,
    quantity: cases,
    quantity_ordered: cases,
    quantity_of_cases: cases,
    unit_of_measure: item.unit_of_measure || item.pack_size || null,
    unit_price: caseCost,
    units_per_case: unitsPerCase || null,
    case_cost: caseCost,
    per_unit_price: Number.isFinite(perUnit) ? perUnit : 0,
    suggested_retail_price:
      item.suggested_retail_price != null && Number.isFinite(Number(item.suggested_retail_price))
        ? Number(item.suggested_retail_price)
        : null,
    dept_code: item.dept_code || null,
    total_units: money(item.total_units ?? (unitsPerCase ? unitsPerCase * cases : cases)),
    extended_price: extended,
    bulk_format: item.bulk_format || (unitsPerCase ? `${cases}x${unitsPerCase}` : null),
    pricing_source: item.pricing_source || null,
    package_mismatch: Boolean(item.package_mismatch),
    expected_units_per_case: item.expected_units_per_case || null,
    tax: money(item.tax_amount ?? item.tax),
    match_note: item.match_note || item.match?.match_note || null,
    match_method: item.match_method || item.match?.match_method || null,
    gap_status: item.gap_status || (item.matched_upc || item.match?.upc ? "resolved" : "pending_resolution"),
    gap_candidates: Array.isArray(item.gap_candidates) ? item.gap_candidates : [],
    candidates: rawCandidates.map((candidate) => {
      if (!candidate || typeof candidate !== "object") return candidate;
      const note = String(candidate.note || "").trim();
      if (/size not in database/i.test(note)) {
        return { ...candidate, note: null };
      }
      return candidate;
    }),
  };
  presented.display_string = item.display_string || pricingDisplay(presented);
  if (presented.matched_upc) presented.gap_status = item.gap_status || "resolved";
  return presented;
}

export function publicInvoice(invoice, items = []) {
  if (!invoice) return invoice;
  const list = items.length ? items : invoice.items || [];
  return {
    id: invoice.id,
    store_id: invoice.store_id,
    supplier_name: invoice.supplier_name || invoice.supplier || null,
    supplier: invoice.supplier_name || invoice.supplier || null,
    supplier_address: invoice.supplier_address || null,
    supplier_phone: invoice.supplier_phone || null,
    supplier_tax_id: invoice.supplier_tax_id || null,
    invoice_number: invoice.invoice_number || null,
    invoice_date: invoice.invoice_date || null,
    po_number: invoice.po_number || null,
    payment_terms: invoice.payment_terms || null,
    product_category: invoice.product_category || null,
    matching_region: invoice.matching_region || null,
    subtotal: money(invoice.subtotal),
    tax_amount: money(invoice.tax_amount),
    total_amount: money(invoice.total_amount),
    item_count: list.length || invoice.item_count || 0,
    image_url: invoice.image_url || null,
    image_urls: Array.isArray(invoice.image_urls)
      ? invoice.image_urls
      : invoice.image_url
        ? [invoice.image_url]
        : [],
    created_at: invoice.created_at,
    processing_status: invoice.processing_status || "ready",
    processing_error: invoice.processing_error ? userVisibleExtractError(invoice.processing_error) : null,
    csv_exported: Boolean(invoice.csv_exported),
    items: list.map(publicItem),
  };
}

export function publicInvoiceSummary(invoice) {
  if (!invoice) return invoice;
  const { items: _items, ...rest } = publicInvoice({ ...invoice, items: [] }, []);
  return {
    ...rest,
    store_name: invoice.store_name || null,
    item_count: invoice.item_count || 0,
  };
}
