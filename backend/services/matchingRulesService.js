/**
 * Category/region matching rules: aliases, size conversions, audit, suppliers.
 * Hardcoded Mexico beverage maps remain the fallback when tables are empty.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { query } from "../lib/db.js";
import { setSizeConversions } from "./sizeExtractorService.js";

export const matchingStore = new AsyncLocalStorage();

const CACHE_TTL_MS = 60_000;
const cache = new Map();

const DEFAULT_SCOPE = { category: "beverages", region: "Mexico" };

function fold(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value) {
  cache.set(key, { at: Date.now(), value });
  return value;
}

export function invalidateMatchingCache() {
  cache.clear();
}

export function matchingPrefsFrom(org) {
  const matching = org?.metadata?.matching && typeof org.metadata.matching === "object" ? org.metadata.matching : {};
  return {
    completed: Boolean(matching.completed),
    region: matching.region || DEFAULT_SCOPE.region,
    categories: Array.isArray(matching.categories) && matching.categories.length ? matching.categories : [DEFAULT_SCOPE.category],
    barcode_scanning: matching.barcode_scanning !== false,
    supplier_catalogs: matching.supplier_catalogs !== false,
    enabled_supplier_ids: Array.isArray(matching.enabled_supplier_ids) ? matching.enabled_supplier_ids.map(Number) : null,
    audit_severities: Array.isArray(matching.audit_severities) && matching.audit_severities.length
      ? matching.audit_severities
      : ["critical", "warning", "info"],
    disabled_audit_rule_ids: Array.isArray(matching.disabled_audit_rule_ids)
      ? matching.disabled_audit_rule_ids.map(Number)
      : [],
  };
}

export async function listCategories() {
  const cached = cacheGet("categories");
  if (cached) return cached;
  const { rows } = await query(
    `SELECT id, category_name, region, key_attributes, required_fields, icon, color
     FROM product_categories
     ORDER BY category_name, region`
  ).catch(() => ({ rows: [] }));
  return cacheSet("categories", rows);
}

export async function listRegions() {
  const cats = await listCategories();
  return [...new Set(cats.map((row) => row.region))];
}

export async function getCategoryConfig(category, region) {
  const cats = await listCategories();
  const name = String(category || DEFAULT_SCOPE.category);
  const loc = String(region || DEFAULT_SCOPE.region);
  return (
    cats.find((row) => row.category_name === name && row.region === loc) ||
    cats.find((row) => row.category_name === name) ||
    cats[0] ||
    null
  );
}

export async function listSuppliers({ region, category } = {}) {
  const { rows } = await query(
    `SELECT id, supplier_name, region, categories, website, contact_email, api_available, api_endpoint,
            csv_columns_expected, last_catalog_update, notes
     FROM regional_suppliers
     ORDER BY region, supplier_name`
  ).catch(() => ({ rows: [] }));
  return rows.filter((row) => {
    if (region && String(row.region).toLowerCase() !== String(region).toLowerCase()) return false;
    if (category) {
      const cats = Array.isArray(row.categories) ? row.categories : [];
      if (!cats.map((c) => String(c).toLowerCase()).includes(String(category).toLowerCase())) return false;
    }
    return true;
  });
}

export async function detectSupplier(name) {
  const needle = fold(name);
  if (!needle || needle.length < 3) return null;
  if (needle.includes("core mark") || needle.includes("coremark")) {
    return { supplier_name: "Core-Mark", region: "USA", categories: ["beverages", "snacks"] };
  }
  const suppliers = await listSuppliers();
  const hits = suppliers.filter((row) => {
    const label = fold(row.supplier_name);
    return needle.includes(label) || label.includes(needle);
  });
  hits.sort((a, b) => {
    const aRegion = needle.includes(fold(a.region)) ? 1 : 0;
    const bRegion = needle.includes(fold(b.region)) ? 1 : 0;
    if (aRegion !== bRegion) return bRegion - aRegion;
    return fold(b.supplier_name).length - fold(a.supplier_name).length;
  });
  return hits[0] || null;
}

export async function listAliasRules({ category, region, organizationId, includeInactive = false } = {}) {
  const params = [];
  const where = [];
  if (category) {
    params.push(category);
    where.push(`category = $${params.length}`);
  }
  if (region) {
    params.push(region);
    where.push(`region = $${params.length}`);
  }
  if (!includeInactive) where.push("active = TRUE");
  if (organizationId) {
    params.push(organizationId);
    where.push(`(organization_id IS NULL OR organization_id = $${params.length})`);
  } else {
    where.push("organization_id IS NULL");
  }
  const { rows } = await query(
    `SELECT id, organization_id, category, region, alias_type, source_value, target_value, priority, active
     FROM alias_rules
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY priority DESC, id`,
    params
  ).catch(() => ({ rows: [] }));
  return rows;
}

export async function listSizeConversions({ region, organizationId } = {}) {
  const params = [];
  const where = ["TRUE"];
  if (organizationId) {
    params.push(organizationId);
    where.push(`(organization_id IS NULL OR organization_id = $${params.length})`);
  } else {
    where.push("organization_id IS NULL");
  }
  const { rows } = await query(
    `SELECT id, organization_id, from_unit, to_unit, region, conversion_factor::float8 AS conversion_factor,
            tolerance_percent::float8 AS tolerance_percent
     FROM size_conversions
     WHERE ${where.join(" AND ")}
     ORDER BY CASE WHEN organization_id IS NULL THEN 1 ELSE 0 END, region, from_unit`,
    params
  ).catch(() => ({ rows: [] }));
  if (!region) return rows;
  const loc = String(region);
  return rows.filter((row) => row.region === "universal" || row.region === loc);
}

export async function listAuditRules({ category } = {}) {
  const params = [];
  let sql = `SELECT id, category, rule_type, field_name, condition, severity FROM audit_rules`;
  if (category) {
    params.push(category);
    sql += ` WHERE category = $1`;
  }
  sql += ` ORDER BY category, severity, field_name`;
  const { rows } = await query(sql, params).catch(() => ({ rows: [] }));
  return rows;
}

function buildFlavorMap(rules) {
  const map = {};
  for (const rule of rules) {
    if (rule.alias_type !== "flavor" || !rule.active) continue;
    const src = fold(rule.source_value);
    const tgt = fold(rule.target_value);
    if (!src || !tgt) continue;
    map[src] = [...new Set([src, tgt, ...(map[src] || [])])];
    map[tgt] = [...new Set([tgt, src, ...(map[tgt] || [])])];
  }
  return map;
}

function buildBrandMap(rules) {
  const map = {};
  for (const rule of rules) {
    if (!["brand", "spelling"].includes(rule.alias_type) || !rule.active) continue;
    const src = fold(rule.source_value);
    const tgt = fold(rule.target_value);
    if (!src || !tgt) continue;
    map[src] = [...new Set([src, tgt, ...(map[src] || [])])];
    map[tgt] = [...new Set([tgt, src, ...(map[tgt] || [])])];
  }
  return map;
}

export function applyAliasRules(text, rules = []) {
  let out = String(text || "");
  const sorted = [...(rules || [])]
    .filter((rule) => rule.active !== false)
    .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0));
  for (const rule of sorted) {
    const source = String(rule.source_value || "").trim();
    const target = String(rule.target_value || "").trim();
    if (!source || !target) continue;
    const escaped = source.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`(?:^|\\b)${escaped}(?:\\b|$)`, "gi"), target);
  }
  return out;
}

export function extraNeedlesFromRules(name, rules = []) {
  const folded = fold(name);
  const padded = ` ${folded} `;
  const out = new Set();
  function hasWord(token) {
    const needle = fold(token);
    if (!needle) return false;
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^| )${escaped}(?: |$)`).test(padded);
  }
  function compact(token) {
    return fold(token).replace(/\s+/g, "");
  }
  for (const rule of rules || []) {
    if (rule.active === false) continue;
    const srcHit = hasWord(rule.source_value);
    const tgtHit = hasWord(rule.target_value);
    if (!srcHit && !tgtHit) continue;
    const src = fold(rule.source_value);
    const tgt = fold(rule.target_value);
    if (src && (srcHit || compact(src).length > 4)) out.add(src);
    if (tgt && (tgtHit || compact(tgt).length > 4)) out.add(tgt);
  }
  return [...out];
}

export async function loadMatchingContext({ category, region, organizationId } = {}) {
  const scope = {
    category: category || DEFAULT_SCOPE.category,
    region: region || DEFAULT_SCOPE.region,
    organizationId: organizationId || null,
  };
  const key = `ctx:${scope.category}:${scope.region}:${scope.organizationId || 0}`;
  const cached = cacheGet(key);
  if (cached) {
    setSizeConversions(cached.conversions);
    return cached;
  }
  const [config, rules, conversions, auditRules] = await Promise.all([
    getCategoryConfig(scope.category, scope.region),
    listAliasRules({ category: scope.category, region: scope.region, organizationId: scope.organizationId }),
    listSizeConversions({ region: scope.region, organizationId: scope.organizationId }),
    listAuditRules({ category: scope.category }),
  ]);
  const context = {
    ...scope,
    config,
    rules,
    conversions,
    auditRules,
    flavorMap: buildFlavorMap(rules),
    brandMap: buildBrandMap(rules),
    requiredFields: Array.isArray(config?.required_fields) ? config.required_fields : ["flavor", "size"],
    keyAttributes: Array.isArray(config?.key_attributes) ? config.key_attributes : [],
  };
  setSizeConversions(conversions);
  return cacheSet(key, context);
}

export async function resolveMatchingScope({ org, invoice, metadata = {}, supplierName } = {}) {
  const prefs = matchingPrefsFrom(org);
  const detected = await detectSupplier(supplierName || metadata.supplier_name || invoice?.supplier_name || invoice?.supplier);
  const category =
    metadata.category ||
    metadata.product_category ||
    invoice?.product_category ||
    detected?.categories?.[0] ||
    prefs.categories[0] ||
    DEFAULT_SCOPE.category;
  const region =
    metadata.region ||
    metadata.matching_region ||
    invoice?.matching_region ||
    detected?.region ||
    prefs.region ||
    DEFAULT_SCOPE.region;
  return { category, region, detected, prefs };
}

export async function saveMatchingPrefs(org, patch = {}) {
  const current = matchingPrefsFrom(org);
  const next = {
    ...current,
    ...patch,
    completed: patch.completed !== undefined ? Boolean(patch.completed) : true,
    categories: Array.isArray(patch.categories) ? patch.categories : current.categories,
    enabled_supplier_ids:
      patch.enabled_supplier_ids !== undefined
        ? (patch.enabled_supplier_ids || []).map(Number)
        : current.enabled_supplier_ids,
    audit_severities: Array.isArray(patch.audit_severities) ? patch.audit_severities : current.audit_severities,
    disabled_audit_rule_ids:
      patch.disabled_audit_rule_ids !== undefined
        ? (patch.disabled_audit_rule_ids || []).map(Number)
        : current.disabled_audit_rule_ids,
  };
  const metadata = { ...(org.metadata || {}), matching: next };
  const { rows } = await query(`UPDATE organizations SET metadata = $2::jsonb WHERE id = $1 RETURNING *`, [
    org.id,
    JSON.stringify(metadata),
  ]);
  invalidateMatchingCache();
  return rows[0];
}

export async function createAliasRule(payload, organizationId = null) {
  const { rows } = await query(
    `INSERT INTO alias_rules (organization_id, category, region, alias_type, source_value, target_value, priority, active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING *`,
    [
      organizationId,
      payload.category,
      payload.region,
      payload.alias_type,
      String(payload.source_value || "").trim(),
      String(payload.target_value || "").trim(),
      Number(payload.priority || 1),
      payload.active !== false,
    ]
  );
  invalidateMatchingCache();
  return rows[0];
}

export async function updateAliasRule(id, payload, organizationId) {
  const { rows } = await query(
    `UPDATE alias_rules SET
       source_value = COALESCE($3, source_value),
       target_value = COALESCE($4, target_value),
       alias_type = COALESCE($5, alias_type),
       category = COALESCE($6, category),
       region = COALESCE($7, region),
       priority = COALESCE($8, priority),
       active = COALESCE($9, active)
     WHERE id = $1 AND (organization_id = $2 OR ($2 IS NULL AND organization_id IS NULL))
     RETURNING *`,
    [
      id,
      organizationId,
      payload.source_value != null ? String(payload.source_value).trim() : null,
      payload.target_value != null ? String(payload.target_value).trim() : null,
      payload.alias_type || null,
      payload.category || null,
      payload.region || null,
      payload.priority != null ? Number(payload.priority) : null,
      payload.active != null ? Boolean(payload.active) : null,
    ]
  );
  invalidateMatchingCache();
  return rows[0] || null;
}

export async function deleteAliasRule(id, organizationId) {
  const { rowCount } = await query(
    `DELETE FROM alias_rules WHERE id = $1 AND organization_id = $2`,
    [id, organizationId]
  );
  invalidateMatchingCache();
  return rowCount > 0;
}

export async function upsertSizeConversion(payload, organizationId) {
  const { rows } = await query(
    `INSERT INTO size_conversions (organization_id, from_unit, to_unit, region, conversion_factor, tolerance_percent)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (organization_id, from_unit, to_unit, region) WHERE organization_id IS NOT NULL
     DO UPDATE SET conversion_factor = EXCLUDED.conversion_factor, tolerance_percent = EXCLUDED.tolerance_percent
     RETURNING *`,
    [
      organizationId,
      payload.from_unit,
      payload.to_unit,
      payload.region || "universal",
      Number(payload.conversion_factor),
      Number(payload.tolerance_percent ?? 5),
    ]
  );
  invalidateMatchingCache();
  setSizeConversions(await listSizeConversions({ organizationId }));
  return rows[0];
}

export async function deleteSizeConversion(id, organizationId) {
  const { rowCount } = await query(
    `DELETE FROM size_conversions WHERE id = $1 AND organization_id = $2`,
    [id, organizationId]
  );
  invalidateMatchingCache();
  return rowCount > 0;
}

export function currentMatchingContext() {
  return matchingStore.getStore() || null;
}

export function withMatchingContext(context, fn) {
  setSizeConversions(context?.conversions || []);
  return matchingStore.run(context || {}, fn);
}
