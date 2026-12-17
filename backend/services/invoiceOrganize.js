export function organizeInvoiceItems(items = []) {
  const list = Array.isArray(items) ? items : [];
  const byUpc = new Map();
  const byCategory = new Map();
  const bySupplier = new Map();

  for (const item of list) {
    const upc = String(item.matched_upc || item.upc || "").trim();
    const upcKey = upc || `unmatched:${item.id || item.item_name}`;
    const existing = byUpc.get(upcKey);
    const quantity = Number(item.quantity) || 0;
    const total = Number(item.total_price || 0);
    if (existing) {
      existing.quantity += quantity;
      existing.total_price += total;
      existing.unit_price = existing.quantity ? existing.total_price / existing.quantity : existing.unit_price;
      existing.lines += 1;
      existing.ids.push(item.id);
    } else {
      byUpc.set(upcKey, {
        upc: upc || null,
        item_name: item.item_name,
        brand: item.brand || "",
        category: item.category || "Uncategorized",
        supplier: item.supplier || "Unknown supplier",
        pack_size: item.pack_size || "",
        quantity,
        unit_price: Number(item.unit_price) || 0,
        total_price: total,
        lines: 1,
        ids: item.id ? [item.id] : [],
        matched: Boolean(upc),
      });
    }

    const category = item.category || "Uncategorized";
    const cat = byCategory.get(category) || { category, items: [], quantity: 0, total_price: 0 };
    cat.items.push(item);
    cat.quantity += quantity;
    cat.total_price += total;
    byCategory.set(category, cat);

    const supplier = item.supplier || "Unknown supplier";
    const sup = bySupplier.get(supplier) || { supplier, items: [], quantity: 0, total_price: 0 };
    sup.items.push(item);
    sup.quantity += quantity;
    sup.total_price += total;
    bySupplier.set(supplier, sup);
  }

  const matched = list.filter((item) => item.matched_upc || item.upc).length;
  const matchRate = list.length ? Math.round((100 * matched) / list.length) : 0;
  const ready = list.length > 0 && matched === list.length;

  return {
    summary: {
      item_count: list.length,
      merged_count: byUpc.size,
      matched,
      unmatched: list.length - matched,
      match_rate: matchRate,
      ready,
      label: list.length
        ? `${list.length} items, ${matchRate}% matched, ${ready ? "ready to export" : "review unmatched lines"}`
        : "No items yet",
    },
    by_upc: [...byUpc.values()].sort((a, b) => a.item_name.localeCompare(b.item_name)),
    by_category: [...byCategory.values()].sort((a, b) => a.category.localeCompare(b.category)),
    by_supplier: [...bySupplier.values()].sort((a, b) => a.supplier.localeCompare(b.supplier)),
  };
}

export function posRows(items, supplierFallback = "") {
  return (items || []).map((item) => {
    const quantity = Number(item.quantity) || 0;
    const unitCost = Number(item.unit_price) || 0;
    const totalCost = Number(item.total_price) || quantity * unitCost;
    return {
      upc: item.matched_upc || item.upc || "",
      item_description: item.item_name || "",
      brand: item.brand || "",
      quantity,
      unit_cost: unitCost,
      total_cost: totalCost,
      category: item.category || "",
      supplier: item.supplier || supplierFallback || "",
      pack_size: item.pack_size || "",
    };
  });
}
