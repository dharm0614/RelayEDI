export function invoiceBadge(inv) {
  const status = inv?.processing_status || inv?.status || "";
  if (status === "failed") return { label: "Failed", tone: "error" };
  if (status === "processing") return { label: "Processing", tone: "pending" };
  if (inv?.csv_exported) return { label: "Exported", tone: "success" };
  if (status === "ready" || !status) return { label: "Ready", tone: "success" };
  return { label: String(status), tone: "neutral" };
}

export function matchConfidence(item) {
  const candidates = Array.isArray(item?.candidates) ? item.candidates : [];
  const matched = candidates.find((row) => row?.upc && row.upc === item?.matched_upc);
  const raw = matched?.confidence ?? item?.match_confidence ?? item?.confidence;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  const pct = n <= 1 ? Math.round(n * 100) : Math.round(n);
  return Math.max(0, Math.min(100, pct));
}

export function jobStage(job) {
  if (!job) return null;
  if (job.status === "failed") return "failed";
  if (job.stage) return job.stage;
  if (job.status === "preparing" || job.status === "uploading") return "uploaded";
  if (job.status === "ready") return "edi";
  return "ocr";
}

export function stageIndex(stage) {
  const order = ["uploaded", "ocr", "upc", "edi"];
  const i = order.indexOf(stage);
  return i < 0 ? 0 : i;
}
