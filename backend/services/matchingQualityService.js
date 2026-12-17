/**
 * Dynamic catalog quality audit driven by audit_rules + category/region.
 */
import { query } from "../lib/db.js";
import { listAuditRules, listAliasRules, matchingPrefsFrom } from "./matchingRulesService.js";

const LIVE = `source NOT IN ('generated')`;

const FLAVOR_HINT = `mango|fresa|straw|peach|durazno|pina|pineapple|coco|banana|limon|lime|cola|orange|naranja|grape|manzana|apple|toronja|cherry|mora|blue|nacho|bbq|barbecue|fuego|chile|hot`;

function categoryFilter(category) {
  const name = String(category || "").toLowerCase().replace(/[^a-z_]/g, "");
  if (name === "beverages") {
    return `(lower(COALESCE(category,'')) LIKE '%beverage%' OR lower(item_name) ~ 'nectar|juice|soda|drink|jugo|bebida')`;
  }
  if (name === "snacks") {
    return `(lower(COALESCE(category,'')) LIKE '%snack%' OR lower(item_name) ~ 'chip|cheeto|dorito|takis|paketax|sabrita|lays')`;
  }
  if (name === "frozen_foods") {
    return `(lower(COALESCE(category,'')) LIKE '%frozen%' OR lower(item_name) ~ 'frozen|ice cream')`;
  }
  if (name === "dairy") {
    return `(lower(COALESCE(category,'')) LIKE '%dairy%' OR lower(item_name) ~ 'milk|yogurt|cheese|crema')`;
  }
  if (!name) return `TRUE`;
  return `(lower(COALESCE(category,'')) LIKE '%${name}%')`;
}

export async function runAuditQuality({ category = "beverages", region = "Mexico", org = null } = {}) {
  const prefs = matchingPrefsFrom(org);
  const severities = new Set(prefs.audit_severities || ["critical", "warning", "info"]);
  const disabled = new Set(prefs.disabled_audit_rule_ids || []);
  const rules = (await listAuditRules({ category })).filter(
    (rule) => severities.has(rule.severity) && !disabled.has(Number(rule.id))
  );
  const findings = [];
  const catSql = categoryFilter(category);

  for (const rule of rules) {
    if (rule.rule_type === "missing_field" && (rule.field_name === "size" || rule.field_name === "serving_size")) {
      const count = (
        await query(
          `SELECT COUNT(*)::int AS n
           FROM upc_database
           WHERE ${LIVE} AND ${catSql}
             AND (size IS NULL OR btrim(size) = '') AND (pack_size IS NULL OR btrim(pack_size) = '')`
        )
      ).rows[0].n;
      const sample = (
        await query(
          `SELECT upc, left(item_name,80) AS item_name, brand, source
           FROM upc_database
           WHERE ${LIVE} AND ${catSql}
             AND (size IS NULL OR btrim(size) = '') AND (pack_size IS NULL OR btrim(pack_size) = '')
           ORDER BY weight DESC NULLS LAST
           LIMIT 25`
        )
      ).rows;
      findings.push({
        rule_id: rule.id,
        rule_type: rule.rule_type,
        field_name: rule.field_name,
        severity: rule.severity,
        condition: rule.condition,
        count,
        sample,
        message: `Missing ${rule.field_name}`,
      });
    } else if (rule.rule_type === "missing_field" && rule.field_name === "flavor") {
      const count = (
        await query(
          `SELECT COUNT(*)::int AS n
           FROM upc_database
           WHERE ${LIVE} AND ${catSql}
             AND item_name !~* $1`
        ,
          [FLAVOR_HINT]
        )
      ).rows[0].n;
      findings.push({
        rule_id: rule.id,
        rule_type: rule.rule_type,
        field_name: rule.field_name,
        severity: rule.severity,
        condition: rule.condition,
        count,
        message: "Missing flavor token in product name",
      });
    } else if (rule.rule_type === "duplicate_gtin") {
      const rows = (
        await query(
          `SELECT upc, COUNT(*)::int AS n, array_agg(left(item_name,40)) AS names
           FROM upc_database
           WHERE ${LIVE}
           GROUP BY upc
           HAVING COUNT(*) > 1
           LIMIT 20`
        )
      ).rows;
      findings.push({
        rule_id: rule.id,
        rule_type: rule.rule_type,
        field_name: rule.field_name,
        severity: rule.severity,
        condition: rule.condition,
        count: rows.length,
        sample: rows,
        message: "Duplicate GTINs",
      });
    } else {
      findings.push({
        rule_id: rule.id,
        rule_type: rule.rule_type,
        field_name: rule.field_name,
        severity: rule.severity,
        condition: rule.condition,
        count: 0,
        message: `${rule.rule_type} (${rule.field_name}) recorded; no automatic scan for this field yet.`,
      });
    }
  }

  const aliasRules = await listAliasRules({ category, region, organizationId: org?.id });
  const unmatchedInvoice = (
    await query(
      `SELECT i.invoice_number, i.supplier_name, i.product_category, i.matching_region, ii.item_name, ii.product_size
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       WHERE (ii.matched_upc IS NULL OR btrim(ii.matched_upc) = '')
         AND ($1 = '' OR COALESCE(i.product_category, $1) = $1)
         AND ($2 = '' OR COALESCE(i.matching_region, $2) = $2)
       ORDER BY i.id DESC, ii.id
       LIMIT 50`,
      [category || "", region || ""]
    )
  ).rows;
  const aliasCoverage = (
    await query(
      `SELECT
         (SELECT COUNT(*)::int FROM product_aliases) AS aliases,
         (SELECT COUNT(DISTINCT upc)::int FROM product_aliases) AS products_with_aliases`
    )
  ).rows[0];

  const critical = findings.filter((row) => row.severity === "critical" && row.count > 0);
  const warning = findings.filter((row) => row.severity === "warning" && row.count > 0);
  return {
    generated_at: new Date().toISOString(),
    category,
    region,
    rules_applied: rules.length,
    alias_rules: aliasRules.length,
    findings,
    critical_count: critical.reduce((sum, row) => sum + row.count, 0),
    warning_count: warning.reduce((sum, row) => sum + row.count, 0),
    unmatched_invoice_lines: unmatchedInvoice,
    alias_coverage: aliasCoverage,
  };
}
