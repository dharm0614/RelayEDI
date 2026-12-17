function csvEscape(value) {
  if (value == null) return "";
  const str = String(value);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function money(value, digits = 2) {
  const n = Number(value);
  if (!Number.isFinite(n)) return (0).toFixed(digits);
  return n.toFixed(digits);
}

function dateCell(value) {
  if (!value) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

export function buildInvoiceCsv(invoice, items = []) {
  const header = [
    "supplier_name",
    "invoice_number",
    "invoice_date",
    "po_number",
    "payment_terms",
    "product_name",
    "size",
    "upc",
    "bulk_format",
    "quantity_of_cases",
    "units_per_case",
    "case_cost",
    "per_unit_price",
    "total_units",
    "extended_price",
    "category",
    "supplier",
  ];
  const rows = items.map((item) =>
    [
      invoice.supplier_name || invoice.supplier || "",
      invoice.invoice_number || "",
      dateCell(invoice.invoice_date),
      invoice.po_number || "",
      invoice.payment_terms || "",
      item.item_name || item.product_name || "",
      item.product_size || "",
      item.matched_upc || item.upc || "",
      item.bulk_format || "",
      item.case_quantity ?? item.quantity_ordered ?? item.quantity ?? "",
      item.units_per_case ?? "",
      money(item.case_cost ?? item.unit_price),
      money(item.per_unit_price, 4),
      item.total_units ?? "",
      money(item.extended_price ?? item.total_price),
      item.category || "",
      invoice.supplier_name || invoice.supplier || item.supplier || "",
    ]
      .map(csvEscape)
      .join(",")
  );
  return [header.join(","), ...rows].join("\n");
}

export function buildModisoftCsv(items, supplierFallback = "") {
  return items
    .map((item) => {
      const match = item.match || {};
      const quantity = Number(item.quantity) || 0;
      const unitCost = Number(item.unit_price) || 0;
      const totalCost = Number(item.total_price) || quantity * unitCost;
      const row = [
        match.upc || item.upc || "",
        match.matched_name || match.description || item.item_name || "",
        match.brand || item.brand || "",
        quantity,
        money(unitCost),
        money(totalCost),
        match.category || item.category || "",
        item.supplier || supplierFallback || "",
      ];
      return row.map(csvEscape).join(",");
    })
    .join("\n");
}
