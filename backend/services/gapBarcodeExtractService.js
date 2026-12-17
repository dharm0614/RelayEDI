/**
 * Second-pass vision: copy printed barcode digits from stored invoice images.
 * Does not invent codes. Matching still requires name/size verification.
 */
import { requireClaudeApiKey } from "../lib/claudeApiKey.js";
import { query } from "../lib/db.js";
import { extractPrintedBarcode, isValidGtin, looksLikeBarcode, normalizeGtin } from "../lib/gtin.js";
import { isInvoiceExtractBusy } from "./claudeVision.js";
import { extractSize } from "./sizeExtractorService.js";
import { catalogProductByUpc, enrichGtin, persistAcceptedProduct, verifyCandidate } from "./gapWebSearchService.js";

const CLAUDE_MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-4-6";
const BARCODE_PROMPT = `Extract all visible barcode numbers from this invoice.

Copy digits that are printed as barcodes, EAN/UPC/GTIN codes, or grouped UPC patterns like 0-12000-00452-0. Also copy the product name or size printed nearest each code.

Do not invent codes. Do not guess a UPC. If a number is a short supplier SKU (under 8 digits), skip it. If no barcode is visible, return an empty list.

Return JSON only, no markdown:
{"barcodes":[{"code":"012345678905","near_text":"JUMEX FRESA 16.9oz"}]}`;

export function parseBarcodeExtractJson(text) {
  const raw = String(text || "").trim();
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1].trim() : raw;
  const first = body.indexOf("{");
  const last = body.lastIndexOf("}");
  if (first === -1 || last === -1) return [];
  let parsed;
  try {
    parsed = JSON.parse(body.slice(first, last + 1));
  } catch {
    return [];
  }
  const rows = Array.isArray(parsed?.barcodes) ? parsed.barcodes : Array.isArray(parsed) ? parsed : [];
  const out = [];
  for (const row of rows) {
    const near = String(row?.near_text || row?.product_name || row?.item_name || "").trim();
    const fromCode = normalizeGtin(row?.code || row?.upc || row?.gtin || row?.barcode);
    const fromNear = extractPrintedBarcode(near);
    const code = looksLikeBarcode(fromCode) ? fromCode : fromNear;
    if (!code || !looksLikeBarcode(code)) continue;
    const upc = normalizeGtin(code);
    if (!isValidGtin(upc) && !looksLikeBarcode(upc)) continue;
    out.push({ code: upc, near_text: near, valid: isValidGtin(upc) });
  }
  return out;
}

function scoreNearText(itemName, nearText) {
  const a = String(itemName || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.length >= 3);
  const b = String(nearText || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ");
  if (!a.length || !b.trim()) return 0;
  let hits = 0;
  for (const tok of a) {
    if (b.includes(tok)) hits += 1;
  }
  return hits / a.length;
}

async function callClaude({ base64, mediaType }) {
  const apiKey = requireClaudeApiKey("Gap-filler Vision");

  let response;
  try {
    response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      signal: AbortSignal.timeout(Number(process.env.CLAUDE_GAP_EXTRACT_TIMEOUT_MS || 45000)),
      body: JSON.stringify({
        model: CLAUDE_MODEL,
        max_tokens: 4096,
        messages: [
          {
            role: "user",
            content: [
              mediaType === "application/pdf"
                ? {
                    type: "document",
                    source: { type: "base64", media_type: "application/pdf", data: base64 },
                  }
                : {
                    type: "image",
                    source: {
                      type: "base64",
                      media_type: mediaType && mediaType.startsWith("image/") ? mediaType : "image/jpeg",
                      data: base64,
                    },
                  },
              { type: "text", text: BARCODE_PROMPT },
            ],
          },
        ],
      }),
    });
  } catch (err) {
    if (err?.name === "TimeoutError" || err?.name === "AbortError" || /aborted/i.test(err?.message || "")) {
      return [];
    }
    throw err;
  }
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Barcode re-extract failed (${response.status}): ${detail.slice(0, 300)}`);
  }
  const payload = await response.json();
  const text = (payload.content || [])
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
  return parseBarcodeExtractJson(text);
}

function asBase64(bytes) {
  if (!bytes) return null;
  if (Buffer.isBuffer(bytes)) return bytes.toString("base64");
  if (typeof bytes === "string") return Buffer.from(bytes, "binary").toString("base64");
  return Buffer.from(bytes).toString("base64");
}

export async function loadStoredInvoiceFiles(invoiceId) {
  const { rows } = await query(
    `SELECT id, filename, mime_type, bytes, page_number
     FROM invoice_files
     WHERE invoice_id = $1
     ORDER BY page_number NULLS LAST, id
     LIMIT 6`,
    [invoiceId]
  );
  return rows.filter((row) => row.bytes);
}

export async function extractBarcodesFromInvoice(invoiceId, { force = false, ignoreBusy = false } = {}) {
  const barcodes = [];
  barcodes.skippedBusy = false;

  if (!force) {
    const cached = (
      await query(`SELECT barcodes, source FROM gap_barcode_extracts WHERE invoice_id = $1 ORDER BY id DESC LIMIT 1`, [
        invoiceId,
      ])
    ).rows[0];
    if (cached) {
      const list = Array.isArray(cached.barcodes) ? cached.barcodes : [];
      const retry = ["skipped_no_vision_key", "no_image", "busy"].includes(String(cached.source || ""));
      if (list.length || !retry) {
        await persistExtractedBarcodes(list);
        return list;
      }
    }
  }

  if (!ignoreBusy && isInvoiceExtractBusy()) {
    barcodes.skippedBusy = true;
    return barcodes;
  }

  const files = await loadStoredInvoiceFiles(invoiceId);
  let source = "claude_vision";
  if (!files.length) {
    source = "no_image";
  } else {
    requireClaudeApiKey("Gap-filler Vision");

    for (const file of files) {
      const base64 = asBase64(file.bytes);
      if (!base64) continue;
      try {
        const found = await callClaude({
          base64,
          mediaType: file.mime_type || "image/jpeg",
        });
        for (const row of found) {
          barcodes.push({ ...row, page_number: file.page_number || null });
        }
      } catch (err) {
        console.warn("Barcode re-extract:", err.message);
      }
    }
  }

  const deduped = [];
  const seen = new Set();
  for (const row of barcodes) {
    const key = `${row.code}|${row.near_text || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(row);
  }

  await query(
    `INSERT INTO gap_barcode_extracts (invoice_id, page_number, barcodes, source)
     VALUES ($1,$2,$3::jsonb,$4)
     ON CONFLICT (invoice_id) DO UPDATE SET
       barcodes = EXCLUDED.barcodes,
       source = EXCLUDED.source,
       created_at = NOW()`,
    [invoiceId, files[0]?.page_number || null, JSON.stringify(deduped), source]
  ).catch(async () => {
    await query(
      `INSERT INTO gap_barcode_extracts (invoice_id, page_number, barcodes, source)
       VALUES ($1,$2,$3::jsonb,$4)`,
      [invoiceId, files[0]?.page_number || null, JSON.stringify(deduped), source]
    );
  });

  await persistExtractedBarcodes(deduped);
  return deduped;
}

async function persistExtractedBarcodes(rows = []) {
  for (const row of rows || []) {
    const upc = normalizeGtin(row?.code);
    if (!looksLikeBarcode(upc)) continue;
    const name = String(row.near_text || "").trim() || `Printed barcode ${upc}`;
    await query(
      `INSERT INTO upc_database (upc, item_name, brand, pack_size, size, category, source, weight, name_normalized)
       VALUES ($1,$2,NULL,NULL,$3,'Grocery','invoice_print',12,$4)
       ON CONFLICT (upc) DO UPDATE SET
         size = COALESCE(upc_database.size, EXCLUDED.size),
         item_name = CASE
           WHEN upc_database.item_name ILIKE 'printed barcode%' THEN EXCLUDED.item_name
           ELSE upc_database.item_name
         END,
         weight = GREATEST(upc_database.weight, EXCLUDED.weight)`,
      [upc, name.slice(0, 200), extractSize(name) || null, name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()]
    ).catch(() => {});
  }
}

export async function matchExtractedBarcodes({ items, barcodes }) {
  const unmatched = (items || []).filter((item) => !String(item.matched_upc || "").trim());
  const assignments = [];
  const usedItems = new Set();
  const usedCodes = new Set();

  for (const barcode of barcodes || []) {
    const code = normalizeGtin(barcode.code);
    if (!looksLikeBarcode(code) || usedCodes.has(code)) continue;
    let product = await catalogProductByUpc(code);
    if (!product) product = await enrichGtin(code);
    if (!product && !isValidGtin(code)) continue;

    let best = null;
    for (const item of unmatched) {
      if (usedItems.has(item.id)) continue;
      const near = barcode.near_text || product?.item_name || "";
      const nameScore = Math.max(scoreNearText(item.item_name, near), scoreNearText(item.item_name, product?.item_name));
      if (product) {
        const check = verifyCandidate(item.item_name, item.product_size || extractSize(item.item_name), product);
        if (!check.ok) continue;
        if (nameScore < 0.25 && !check.catalogSize) continue;
      } else if (nameScore < 0.4) {
        continue;
      }
      const score = nameScore + (product ? 0.3 : 0);
      if (!best || score > best.score) best = { item, score, product };
    }

    if (!best || best.score < 0.35) continue;
    if (best.product) {
      await persistAcceptedProduct(best.product, best.item.item_name, "image_extract");
    }
    usedItems.add(best.item.id);
    usedCodes.add(code);
    assignments.push({
      item: best.item,
      upc: best.product?.upc || code,
      product: best.product,
      method: "image_extract",
    });
  }

  return assignments;
}
