/**
 * Parse digital distributor invoices (Core-Mark / similar) from selectable PDF text.
 * Does not invent GTINs: uses the UPC printed on each line.
 */
import { gtinCheckDigit, isValidGtin, looksLikeBarcode, normalizeGtin } from "../lib/gtin.js";
import { extractSize, parsePackAndSize } from "./sizeExtractorService.js";
import { extractPdfPageLines, isPdfUpload, pdfHasSelectableText } from "./pdfTextService.js";

const UOM = "BX|EA|CS|CT|PK|DL|RL"; // RL = roll: snuff and nicotine pouches.
const LINE_START = new RegExp(`^(\\d{4,8})\\s+(\\d{8,14})\\s+(\\d+)\\s+(${UOM})\\*?\\s+(.+)$`, "i");
const SKIP = /commodity total|less special discount|continued|special charges|technology|fuel surcharge|^--\s*\d+\s+of\s+\d+/i;
const SIZE_UNIT = {
  z: "oz",
  oz: "oz",
  g: "g",
  ml: "ml",
  l: "L",
  gl: "gal",
  gal: "gal",
  pt: "pt",
};

function coreMarkUpc(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  if (digits.length === 11) {
    const withCheck = `${digits}${gtinCheckDigit(digits)}`;
    if (isValidGtin(withCheck)) return withCheck;
  }
  const normalized = normalizeGtin(digits);
  return looksLikeBarcode(normalized) ? normalized : digits;
}

function isPriceToken(tok) {
  // A is the "apply suggested retail" / advertised-price flag on Core-Mark
  // cigarette and snuff lines (2.00 A). Same column as T/N/D/F.
  if (/^(T|N|D|F|A)$/i.test(tok)) return true;
  if (/^[+-]?(?:\d+\.\d+|\.\d+)-?$/.test(tok)) return true;
  if (/^\d+\.\d*-$/.test(tok)) return true;
  return false;
}

function toNumber(tok) {
  const n = Number(String(tok || "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function peelPrices(tokens) {
  const t = [...tokens];
  const tail = [];
  while (t.length && isPriceToken(t.at(-1))) {
    tail.unshift(t.pop());
  }
  return { body: t, tail };
}

function peelPack(tokens) {
  const t = [...tokens];
  if (!t.length) return { pack: null, nameTokens: t };
  if (/^pt$/i.test(t.at(-1)) && /^\d+$/.test(t.at(-2) || "") && /\d+z$/i.test(t.at(-3) || "")) {
    return { pack: t.slice(-3).join(" "), nameTokens: t.slice(0, -3) };
  }
  if (/^ct$/i.test(t.at(-1)) && /^\d+$/.test(t.at(-2) || "")) {
    return { pack: t.slice(-2).join(" "), nameTokens: t.slice(0, -2) };
  }
  // Snuff rolls print pack as 5/TIN (five tins per roll), not 5/1.5 Z.
  if (/^\d+\/[A-Za-z]{2,4}$/i.test(t.at(-1))) {
    return { pack: t.at(-1), nameTokens: t.slice(0, -1) };
  }
  if (/^[a-z]{1,3}$/i.test(t.at(-1)) && /^\d+\/[\d.]+$/i.test(t.at(-2) || "")) {
    return { pack: t.slice(-2).join(" "), nameTokens: t.slice(0, -2) };
  }
  if (/^\d+\/[\d.]+[a-z]{1,3}$/i.test(t.at(-1))) {
    return { pack: t.at(-1), nameTokens: t.slice(0, -1) };
  }
  if (/^\d+\/[\d.]+$/i.test(t.at(-1))) {
    return { pack: t.at(-1), nameTokens: t.slice(0, -1) };
  }
  if (/^\d{1,3}$/.test(t.at(-1))) {
    return { pack: t.at(-1), nameTokens: t.slice(0, -1) };
  }
  return { pack: null, nameTokens: t };
}

function packToSize(pack) {
  const text = String(pack || "");
  const amount = String.raw`(?:\d+(?:\.\d+)?|\.\d+)`;
  const glued = text.match(new RegExp(`(${amount})\\/(${amount})(?:\\s*)([A-Za-z]{1,3})?`, "i"));
  if (glued) {
    const unit = SIZE_UNIT[String(glued[3] || "").toLowerCase()] || glued[3] || null;
    const each = glued[2].startsWith(".") ? `0${glued[2]}` : glued[2];
    const count = Number(glued[1]);
    const size = unit ? `${each}${unit}` : null;
    return {
      size,
      units_per_case: count || null,
      bulk_format: size ? `${count}x${size}` : text.replace(/\s+/g, ""),
    };
  }
  const tin = text.match(/^(\d+)\/(TIN|CAN)$/i);
  if (tin) {
    return { size: `${tin[1]}ct`, units_per_case: Number(tin[1]), bulk_format: `${tin[1]}x${tin[2].toLowerCase()}` };
  }
  const ct = text.match(/^(\d+)\s*CT$/i);
  if (ct) {
    return { size: `${ct[1]}ct`, units_per_case: Number(ct[1]), bulk_format: `${ct[1]}ct` };
  }
  const count = text.match(/^\d{1,4}$/);
  if (count) {
    return { size: null, units_per_case: Number(text), bulk_format: text };
  }
  const oz = text.match(/(\d+(?:\.\d+)?)\s*Z(?:\s+(\d+)\s+PT)?/i);
  if (oz) {
    const size = `${oz[1]}oz`;
    return { size, units_per_case: null, bulk_format: oz[2] ? `${oz[2]}pt ${size}` : size };
  }
  return { size: extractSize(text), units_per_case: null, bulk_format: text || null };
}

function pricesFromTail(tail, quantity) {
  const nums = tail.filter((tok) => !/^[A-Z]$/i.test(tok)).map(toNumber);
  if (nums.length >= 5) {
    // nums[0] is distributor suggested retail when the delivery invoice prints it.
    // Keep it nullable and only write it into ABC when present.
    return { unit_retail: nums[0], unit_price: nums[3], extended_price: nums[4] };
  }
  if (nums.length >= 2) {
    return { unit_retail: null, unit_price: nums[nums.length - 2], extended_price: nums[nums.length - 1] };
  }
  if (nums.length === 1) {
    const qty = Number(quantity) || 1;
    return { unit_retail: null, unit_price: nums[0], extended_price: nums[0] * qty };
  }
  return { unit_retail: null, unit_price: 0, extended_price: 0 };
}

export function parseCoreMarkLine(line, { section = "" } = {}) {
  const raw = String(line || "").trim();
  if (!raw || SKIP.test(raw) || /\*{3}\s*$/.test(raw)) return null;
  const hit = raw.match(LINE_START);
  if (!hit) return null;
  const [, sku, upcRaw, quantity, uom, rest] = hit;
  const tokens = rest.trim().split(/\s+/);
  const { body, tail } = peelPrices(tokens);
  const { pack, nameTokens } = peelPack(body);
  const itemName = nameTokens.join(" ").trim();
  if (!itemName) return null;
  const packInfo = packToSize(pack);
  const parsedPack = parsePackAndSize(`${itemName} ${pack || ""}`);
  const prices = pricesFromTail(tail, quantity);
  const upc = coreMarkUpc(upcRaw);
  const size = packInfo.size || parsedPack?.size || extractSize(itemName) || null;
  let units = packInfo.units_per_case || parsedPack?.units_per_case || null;
  const normalizedUom = String(uom || "EA").replace(/\*$/, "").toUpperCase();
  if (normalizedUom === "EA") {
    // In the store's ABC import profile, EA rows are booked as eaches. Any
    // inner-pack text in the product name is descriptive, not the pack field.
    units = 1;
  } else if (normalizedUom === "CT" && !units && /CIGARETTES/i.test(section)) {
    units = 10;
  }
  const deptCode = /CIGARETTES/i.test(section) ? "010" : prices.unit_retail ? "001" : "000";
  return {
    item_name: pack ? `${itemName} ${pack}` : itemName,
    product_name: itemName,
    size,
    sku,
    upc,
    barcode: upc,
    gtin: upc,
    quantity: Number(quantity) || 0,
    units_per_case: units,
    bulk_format: packInfo.bulk_format || (units && size ? `${units}x${size}` : pack),
    unit_of_measure: normalizedUom,
    unit_price: prices.unit_price,
    extended_price: prices.extended_price,
    total_price: prices.extended_price,
    unit_retail: prices.unit_retail || null,
    dept_code: deptCode,
    tax: 0,
  };
}

export function looksLikeCoreMark(text) {
  const blob = String(text || "");
  if (!/core[\s-]?mark/i.test(blob)) return false;
  const lines = blob.split(/\n/);
  let hits = 0;
  for (const line of lines) {
    if (LINE_START.test(line.trim())) hits += 1;
    if (hits >= 3) return true;
  }
  return hits >= 3;
}

function headerFromText(text) {
  const blob = String(text || "");
  const control = blob
    .split(/\n/)
    .map((line) => line.trim())
    .find((line) => /^\d{5,6}\s+\d{2,3}\s+\d{6,8}\s+\d+\s*$/.test(line));
  const invoice = control ? control.split(/\s+/)[2] : null;
  const date = /\b(20\d{2}-\d{2}-\d{2})\b/.exec(blob)?.[1] || null;
  const terms = /NET\s+\d+\s+DAYS/i.exec(blob)?.[0] || null;
  const phone = /\b(\d{3}\s+\d{3}-\d{4})\b/.exec(blob)?.[1] || null;
  const tax = /TAX ID\s+(\d+)/i.exec(blob)?.[1] || null;
  return {
    supplier_name: "CORE-MARK US, LLC",
    supplier_address: /REMIT TO:\s*([^\n]+)/i.exec(blob)?.[1]?.trim() || null,
    supplier_phone: phone,
    supplier_tax_id: tax,
    invoice_number: invoice,
    invoice_date: date,
    payment_terms: terms,
  };
}

// "LESS SPECIAL DISCOUNT  1.00-  1.00-" prints on its own line right after the
// discounted item: first number is the per-case allowance, second is the
// extended (per-case x qty). The billed/net cost the back office books is the
// line cost minus this allowance, so it must be applied — not skipped.
const SPECIAL_DISCOUNT = /LESS\s+SPECIAL\s+DISCOUNT\s+([\d.]+)-\s+([\d.]+)-/i;

export function parseCoreMarkText(text) {
  const lines = String(text || "").split(/\n/);
  const items = [];
  const seen = new Set();
  let section = "";
  for (const line of lines) {
    const trimmed = String(line || "").trim();
    if (/\*{3}\s*$/.test(trimmed)) {
      section = trimmed;
      continue;
    }
    const discount = String(line).match(SPECIAL_DISCOUNT);
    if (discount && items.length) {
      const perCase = toNumber(discount[1]);
      const extended = toNumber(discount[2]);
      const last = items[items.length - 1];
      last.unit_price = round2(last.unit_price - perCase);
      last.extended_price = round2(last.extended_price - extended);
      last.total_price = last.extended_price;
      continue;
    }
    const item = parseCoreMarkLine(line, { section });
    if (!item) continue;
    const key = `${item.sku}|${item.upc}|${item.item_name}|${item.quantity}|${item.extended_price}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  const header = headerFromText(text);
  const lineTotal = items.reduce((sum, item) => sum + Number(item.extended_price || 0), 0);
  return {
    source: "pdf_text",
    ...header,
    notes: null,
    po_number: null,
    subtotal: lineTotal,
    tax_amount: 0,
    total_amount: lineTotal,
    items,
  };
}

export function parseDigitalInvoiceText(text) {
  if (looksLikeCoreMark(text) || String(text || "").split(/\n/).filter((line) => LINE_START.test(line.trim())).length >= 5) {
    const parsed = parseCoreMarkText(text);
    if (parsed.items.length) return parsed;
  }
  return null;
}

export async function parseDigitalInvoiceBuffer({ buffer, mediaType } = {}) {
  if (!isPdfUpload(mediaType, buffer)) return null;
  let extractedPdf;
  try {
    extractedPdf = await extractPdfPageLines(buffer);
  } catch (err) {
    console.warn("PDF text extract failed:", err.message);
    return null;
  }
  if (!pdfHasSelectableText(extractedPdf)) return null;
  const parsed = parseDigitalInvoiceText(extractedPdf.text);
  if (!parsed?.items?.length) return null;
  return {
    ...parsed,
    source: parsed.source || "pdf_text",
    page_count: extractedPdf.page_count,
  };
}
