/**
 * Phase 4: daily / weekly / monthly catalog health.
 *
 *   node scripts/catalogHealthMonitor.js --period daily
 *   node scripts/catalogHealthMonitor.js --period weekly
 *   node scripts/catalogHealthMonitor.js --period monthly
 */
import dotenv from "dotenv";
dotenv.config();

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pool, query } from "../lib/db.js";
import { catalogHealthCounts, qualityScore } from "../services/catalogValidationService.js";
import { runCatalogAuditCleanup } from "./catalogAuditCleanup.js";
import { runMatcherRegression, runSelfMatchSample, MEXICO_CENTRAL_MIN_RATE } from "./matcherRegression.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function periodArg() {
  const flag = process.argv.find((item) => item.startsWith("--period="));
  if (flag) return flag.slice("--period=".length);
  const i = process.argv.indexOf("--period");
  if (i >= 0) return process.argv[i + 1];
  return "daily";
}

async function saveSnapshot(period, report) {
  await query(
    `INSERT INTO catalog_health_snapshots (period, scanned, issues_found, data_quality_score, report)
     VALUES ($1,$2,$3,$4,$5::jsonb)`,
    [period, report.scanned || 0, report.issues_found || 0, report.data_quality_score || 0, JSON.stringify(report)]
  );
  await query(
    `INSERT INTO catalog_jobs (name, last_run_at, result)
     VALUES ($1, NOW(), $2::jsonb)
     ON CONFLICT (name) DO UPDATE SET last_run_at = NOW(), result = EXCLUDED.result`,
    [`catalog_health_${period}`, JSON.stringify({ score: report.data_quality_score, issues: report.issues_found, at: new Date().toISOString() })]
  );
}

function alertsFrom(counts, extra = {}) {
  const alerts = [];
  if (Number(counts.invalid_barcode) > 0) alerts.push(`invalid barcodes: ${counts.invalid_barcode}`);
  if (Number(counts.garbage_size) > 0) alerts.push(`garbage sizes: ${counts.garbage_size}`);
  if (Number(counts.null_brand) > 0) alerts.push(`null brands: ${counts.null_brand}`);
  if (Number(extra.self_match_failures) > 0) alerts.push(`self-match failures: ${extra.self_match_failures}`);
  if (extra.mexico_rate != null && extra.mexico_rate < MEXICO_CENTRAL_MIN_RATE) {
    alerts.push(`Mexico Central match rate ${(extra.mexico_rate * 100).toFixed(1)}% dropped below 82.7%`);
  }
  return alerts;
}

export async function runDailyHealth() {
  const counts = await catalogHealthCounts();
  const issues = Number(counts.invalid_barcode) + Number(counts.garbage_size) + Number(counts.null_brand);
  const score = qualityScore(counts);
  const report = {
    period: "daily",
    scanned: counts.total,
    counts,
    issues_found: issues,
    data_quality_score: score,
    alerts: alertsFrom(counts),
    pass: issues === 0,
  };
  await saveSnapshot("daily", report);
  return report;
}

export async function runWeeklyHealth() {
  const counts = await catalogHealthCounts();
  const total = Number(counts.valid || 0) + Number(counts.warning || 0) || 400;
  const sample = Math.max(40, Math.min(400, Math.ceil(total * 0.1)));
  const selfMatch = await runSelfMatchSample({ limit: sample });
  const regression = await runMatcherRegression({ selfMatchLimit: 40 });
  const issues = selfMatch.failures.length + (regression.pass ? 0 : 1);
  const score = qualityScore(counts, {
    self_match_failures: selfMatch.failures.length,
    self_match_scanned: selfMatch.scanned,
  });
  const report = {
    period: "weekly",
    scanned: selfMatch.scanned,
    counts,
    self_match: { scanned: selfMatch.scanned, failures: selfMatch.failures.length },
    mexico: regression.mexico,
    issues_found: issues,
    data_quality_score: score,
    alerts: alertsFrom(counts, {
      self_match_failures: selfMatch.failures.length,
      mexico_rate: regression.mexico.rate,
    }),
    pass: selfMatch.pass && regression.pass,
  };
  await saveSnapshot("weekly", report);
  return report;
}

export async function runMonthlyHealth() {
  const audit = await runCatalogAuditCleanup({
    dryRun: false,
    selfMatchLimit: Number(process.env.MONTHLY_SELF_MATCH_LIMIT || 2000),
  });
  const regression = await runMatcherRegression({ selfMatchLimit: 80 });
  const report = {
    period: "monthly",
    scanned: audit.stats.scanned,
    audit: { stats: audit.stats, score: audit.data_quality_score },
    mexico: regression.mexico,
    issues_found: audit.stats.self_match_failed + audit.stats.barcodes_invalid,
    data_quality_score: audit.data_quality_score,
    alerts: alertsFrom(audit.after, {
      self_match_failures: audit.stats.self_match_failed,
      mexico_rate: regression.mexico.rate,
    }),
    pass: regression.pass,
  };
  await saveSnapshot("monthly", report);
  return report;
}

export async function runCatalogHealth(period = "daily") {
  if (period === "weekly") return runWeeklyHealth();
  if (period === "monthly") return runMonthlyHealth();
  return runDailyHealth();
}

if (process.argv[1] && process.argv[1].endsWith("catalogHealthMonitor.js")) {
  const period = periodArg();
  runCatalogHealth(period)
    .then(async (report) => {
      const outDir = process.env.UPC_REPORT_DIR || path.join(__dirname, "../reports");
      fs.mkdirSync(outDir, { recursive: true });
      const dest = path.join(outDir, `catalog-health-${period}.json`);
      fs.writeFileSync(dest, JSON.stringify(report, null, 2));
      console.log(JSON.stringify({ wrote: dest, period, pass: report.pass, score: report.data_quality_score, alerts: report.alerts, issues: report.issues_found }, null, 2));
      if (!report.pass && process.env.CATALOG_HEALTH_STRICT === "1") process.exitCode = 2;
      await pool.end();
    })
    .catch(async (err) => {
      console.error(err);
      await pool.end().catch(() => {});
      process.exit(1);
    });
}
