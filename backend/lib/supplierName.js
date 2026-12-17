/**
 * Keep invoice supplier_name as the wholesaler who issued the invoice,
 * never the convenience store that received it (SOLD TO / SHIP TO).
 */

export function foldName(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function namesReferToSameParty(a, b) {
  const left = foldName(a);
  const right = foldName(b);
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.startsWith(`${right} `) || right.startsWith(`${left} `)) return true;
  const compactLeft = left.replace(/\s+/g, "");
  const compactRight = right.replace(/\s+/g, "");
  return compactLeft.length >= 5 && compactLeft === compactRight;
}

const KNOWN_WHOLESALERS = [
  { pattern: /\bcore[\s-]?mark\b/i, name: "CORE-MARK US, LLC" },
  { pattern: /\bmexico\s*central\b/i, name: "Mexico Central Foods" },
  { pattern: /\bmclane\b/i, name: "McLane Company" },
  { pattern: /\bpepsi\s+beverages?\b/i, name: "PEPSI BEVERAGES COMPANY" },
  { pattern: /\bcoca[-\s]?cola\s+(refreshments|bottling|swire)/i, name: "Coca-Cola" },
  { pattern: /\babc\s+(fine\s+wine|beverage|wholesale|store)\b/i, name: "ABC" },
  { pattern: /\bkehe\b/i, name: "KeHE" },
  { pattern: /\bunifi\b|\bunified\s+grocers\b/i, name: "UNFI" },
];

export function recoverWholesalerName(haystack) {
  const text = String(haystack || "");
  if (!text.trim()) return null;
  for (const row of KNOWN_WHOLESALERS) {
    if (row.pattern.test(text)) return row.name;
  }
  return null;
}

function customerLabels(party = {}) {
  return [party.storeName, party.orgName, party.userStoreName].filter(Boolean);
}

export function isCustomerName(candidate, party = {}) {
  return customerLabels(party).some((name) => namesReferToSameParty(candidate, name));
}

export function sanitizeSupplierName(candidate, party = {}, extras = {}) {
  let name = String(candidate || "").trim() || null;
  if (name && isCustomerName(name, party)) name = null;
  if (!name) {
    name = recoverWholesalerName(
      [extras.address, extras.notes, extras.rawHeader, extras.customerName].filter(Boolean).join("\n")
    );
  }
  if (name && isCustomerName(name, party)) name = null;
  return name;
}

export function applySupplierGuard(extracted, party = {}) {
  if (!extracted || typeof extracted !== "object") return extracted;
  const supplier = sanitizeSupplierName(extracted.supplier_name, party, {
    address: extracted.supplier_address,
    notes: extracted.notes,
    customerName: extracted.customer_name,
  });
  const items = Array.isArray(extracted.items)
    ? extracted.items.map((item) => {
        const itemSupplier = sanitizeSupplierName(item.supplier, party, {
          address: extracted.supplier_address,
          notes: extracted.notes,
        });
        return { ...item, supplier: itemSupplier || supplier || null };
      })
    : extracted.items;
  return { ...extracted, supplier_name: supplier, items };
}

export function extractPromptAddendum({ storeName, orgName } = {}) {
  const store = String(storeName || "").trim();
  const org = String(orgName || "").trim();
  const lines = [
    "SUPPLIER vs STORE:",
    "supplier_name is the wholesaler/distributor who ISSUED the invoice (letterhead, FROM, remit-to).",
    "It is never the convenience store that received the goods.",
    "SOLD TO, SHIP TO, BILL TO, and CUSTOMER are the store. Put that in customer_name if present.",
  ];
  if (store) {
    lines.push(`The receiving store for this upload is "${store}". Do not put that name in supplier_name.`);
  }
  if (org && foldName(org) !== foldName(store)) {
    lines.push(`Do not use the organization name "${org}" as supplier_name either.`);
  }
  return `\n\n${lines.join("\n")}`;
}
