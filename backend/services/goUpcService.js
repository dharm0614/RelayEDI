import { query } from "../lib/db.js";
import { cacheGet, cacheSet } from "./cacheService.js";
import { REDIS_PREFIX } from "../lib/config.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { isValidGtin, normalizeGtin } from "../lib/gtin.js";
import { extractSize, sizesCompatible } from "./sizeExtractorService.js";
import { validateCatalogProduct } from "../lib/catalogValidator.js";
import { upsertFlavorAlias } from "./catalogValidationService.js";
import { isVapeProduct, parseVapeMetadata } from "../lib/vapeMeta.js";

// Official docs: GET https://go-upc.com/api/v1/code/:code (barcode-only, 2 req/s).
const API_BASE = process.env.GO_UPC_API_BASE || "https://go-upc.com/api/v1/code";
const COST_CENTS = 2;
const CODE_TTL = 60 * 60 * 24 * 30;
const NEGATIVE_TTL = 60 * 60 * 24;
let nextSlot = 0;

export function isGoUpcConfigured() {
  const key = process.env.GO_UPC_API_KEY || "";
  return key.length > 8 && !key.includes("[your");
}

function codeKey(code) {
  return `${REDIS_PREFIX}goupc:code:${code}`;
}

function nameKey(name) {
  return `${REDIS_PREFIX}goupc:name:${normalizeName(name)}`;
}

export function mapGoUpcProduct(payload, code) {
  const product = payload?.product || payload || {};
  const specs = Array.isArray(product.specs) ? product.specs : [];
  const sizeSpec = specs.find((pair) => /size|volume|weight|pack/i.test(String(pair?.[0] || "")));
  const upc = normalizeGtin(product.upc || product.ean || payload?.code, code);
  const mapped = {
    upc,
    item_name: product.name || `Unknown ${code}`,
    brand: product.brand || null,
    description: product.description || null,
    pack_size: sizeSpec?.[1] || null,
    category: product.category || product.categoryPath?.at(-1) || "Grocery",
    image_url: product.imageUrl || null,
    source: "go_upc",
    weight: 12,
    name_normalized: normalizeName(product.name || ""),
    gtin_valid: isValidGtin(upc),
    specs,
  };
  if (isVapeProduct(mapped)) {
    const meta = parseVapeMetadata(mapped);
    mapped.category = "Vapes";
    mapped.nicotine_strength_mg = meta.nicotine_strength_mg;
    mapped.device_type = meta.device_type;
    mapped.size = meta.size || mapped.pack_size;
  }
  return mapped;
}

async function throttle() {
  const now = Date.now();
  const earliest = nextSlot;
  nextSlot = Math.max(now, earliest) + 550;
  const wait = earliest - now;
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
}

async function recordCall({ code, queryName, cached, status, cost }) {
  await query(
    `INSERT INTO go_upc_calls (code, query_name, cached, status, cost_cents)
     VALUES ($1,$2,$3,$4,$5)`,
    [code || null, queryName || null, cached, status, cost]
  );
}

export async function upsertCatalogProduct(product, { strict = false } = {}) {
  const source = product.source || "go_upc";
  const requireStrict = strict || String(source).startsWith("supplier");
  const result = validateCatalogProduct(product, { strict: requireStrict });
  if (requireStrict && !result.strict_ok) {
    const { logValidationIssues } = await import("./catalogValidationService.js");
    await logValidationIssues(product, result, { source });
    const err = new Error(result.errors.map((row) => row.message).join(" ") || "Catalog row failed validation.");
    err.validation = result;
    err.rejected = true;
    throw err;
  }
  const normalized = result.normalized;
  let size = normalized.size || product.size || extractSize(product.item_name);
  let packSize = product.pack_size || size;
  const existing = (
    await query(`SELECT size, pack_size FROM upc_database WHERE upc = $1 LIMIT 1`, [
      normalized.upc || product.upc,
    ])
  ).rows[0];
  // Distributor files often print 16.9oz on the 11.3oz Jumex GTIN. Keep the
  // catalog size when the incoming pack conflicts instead of overwriting it.
  if (existing?.size && size && sizesCompatible(existing.size, size) < 0) {
    size = existing.size;
    if (existing.pack_size) packSize = existing.pack_size;
  }
  const { rows } = await query(
    `INSERT INTO upc_database (upc, item_name, brand, description, pack_size, category, source, image_url, weight, last_fetched_at, name_normalized, size, flavor, original_flavor, size_value, size_unit, validation_status, validated_at, validation_notes, nicotine_strength_mg, device_type)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, NOW(), $10, $11, $12, $13, $14, $15, $16, NOW(), $17, $18, $19)
     ON CONFLICT (upc) DO UPDATE SET
       item_name = EXCLUDED.item_name,
       brand = COALESCE(EXCLUDED.brand, upc_database.brand),
       description = COALESCE(EXCLUDED.description, upc_database.description),
       pack_size = COALESCE(EXCLUDED.pack_size, upc_database.pack_size),
       category = COALESCE(EXCLUDED.category, upc_database.category),
       source = CASE WHEN upc_database.source = 'user_correction' THEN upc_database.source ELSE EXCLUDED.source END,
       image_url = COALESCE(EXCLUDED.image_url, upc_database.image_url),
       weight = GREATEST(upc_database.weight, EXCLUDED.weight),
       last_fetched_at = NOW(),
       name_normalized = EXCLUDED.name_normalized,
       size = COALESCE(EXCLUDED.size, upc_database.size),
       flavor = COALESCE(EXCLUDED.flavor, upc_database.flavor),
       original_flavor = COALESCE(EXCLUDED.original_flavor, upc_database.original_flavor),
       size_value = COALESCE(EXCLUDED.size_value, upc_database.size_value),
       size_unit = COALESCE(EXCLUDED.size_unit, upc_database.size_unit),
       validation_status = EXCLUDED.validation_status,
       validated_at = NOW(),
       validation_notes = EXCLUDED.validation_notes,
       nicotine_strength_mg = COALESCE(EXCLUDED.nicotine_strength_mg, upc_database.nicotine_strength_mg),
       device_type = COALESCE(EXCLUDED.device_type, upc_database.device_type)
     RETURNING *`,
    [
      normalized.upc || product.upc,
      normalized.item_name || product.item_name,
      normalized.brand || product.brand,
      product.description,
      packSize,
      product.category,
      source,
      product.image_url || null,
      product.weight || 12,
      product.name_normalized || normalizeName(normalized.item_name || product.item_name),
      size,
      normalized.flavor || "original",
      normalized.original_flavor,
      normalized.size_value,
      normalized.size_unit,
      result.validation_status,
      result.errors[0]?.message || result.warnings[0]?.message || null,
      product.nicotine_strength_mg ?? null,
      product.device_type ?? null,
    ]
  );
  const stored = rows[0];
  try {
    const { replaceProductAliases } = await import("./productAliasService.js");
    await replaceProductAliases(stored);
    if (normalized.original_flavor && normalized.flavor) {
      await upsertFlavorAlias(normalized.original_flavor, normalized.flavor, { source });
    }
  } catch {
    // Aliases table is created by migration 016; ingest still succeeds.
  }
  return stored;
}

async function fetchLive(code) {
  await throttle();
  const response = await fetch(`${API_BASE}/${encodeURIComponent(code)}`, {
    headers: { Authorization: `Bearer ${process.env.GO_UPC_API_KEY}` },
  });
  if (response.status === 404) return { status: 404, body: null };
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Go-UPC ${response.status}: ${text.slice(0, 180)}`);
  }
  return { status: 200, body: await response.json() };
}

function demoProduct(code) {
  const known = {
    781138811156: {
      product: {
        name: "On the Border Queso Jalapeno 15.25oz",
        brand: "On the Border",
        category: "Dips & Spreads",
        upc: 781138811156,
      },
    },
  };
  if (known[code]) return known[code];
  return {
    product: {
      name: `Go-UPC demo ${code}`,
      brand: "Go-UPC",
      category: "Grocery",
      upc: code,
      description: "Offline fallback — set GO_UPC_API_KEY for live lookups.",
    },
  };
}

export async function lookupCode(code, { queryName = null } = {}) {
  const clean = normalizeGtin(code);
  if (clean.length < 8) return null;

  const cached = await cacheGet(codeKey(clean));
  if (cached) {
    await recordCall({ code: clean, queryName, cached: true, status: cached.status || "cache", cost: 0 });
    if (cached.status === "miss") return null;
    return cached.product;
  }

  let payload;
  let status = "ok";
  try {
    if (isGoUpcConfigured()) {
      const live = await fetchLive(clean);
      if (live.status === 404) {
        await cacheSet(codeKey(clean), { status: "miss" }, NEGATIVE_TTL);
        await recordCall({ code: clean, queryName, cached: false, status: "miss", cost: COST_CENTS });
        return null;
      }
      payload = live.body;
    } else {
      payload = demoProduct(clean);
      status = "demo";
    }
  } catch (err) {
    await recordCall({ code: clean, queryName, cached: false, status: "error", cost: 0 });
    console.warn("Go-UPC lookup failed:", err.message);
    return null;
  }

  const product = mapGoUpcProduct(payload, clean);
  if (!isValidGtin(product.upc)) {
    await recordCall({ code: clean, queryName, cached: false, status: "invalid_gtin", cost: isGoUpcConfigured() ? COST_CENTS : 0 });
    return null;
  }
  await cacheSet(codeKey(clean), { status, product }, CODE_TTL);
  if (queryName) await cacheSet(nameKey(queryName), { upc: product.upc }, CODE_TTL);
  await upsertCatalogProduct(product);
  await recordCall({
    code: clean,
    queryName,
    cached: false,
    status,
    cost: isGoUpcConfigured() ? COST_CENTS : 0,
  });
  return product;
}

export async function cachedNameAlias(name) {
  return cacheGet(nameKey(name));
}

export async function rememberNameAlias(name, upc, source = "go_upc") {
  const normalized = normalizeName(name);
  if (!normalized || !upc) return;
  await cacheSet(nameKey(name), { upc }, CODE_TTL);
  await query(
    `INSERT INTO upc_name_aliases (name_normalized, upc, source, hits)
     VALUES ($1,$2,$3,1)
     ON CONFLICT (name_normalized, upc) DO UPDATE SET
       hits = upc_name_aliases.hits + 1,
       source = CASE
         WHEN upc_name_aliases.source = 'user_correction' THEN upc_name_aliases.source
         ELSE EXCLUDED.source
       END,
       updated_at = NOW()`,
    [normalized, upc, source]
  );
}

/** Public alias used by invoice matching and the loader. */
export async function queryGoUpcByBarcode(barcode, options = {}) {
  return lookupCode(barcode, options);
}
