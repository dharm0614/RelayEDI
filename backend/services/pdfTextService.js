/**
 * Pull selectable text from a digital PDF. Used so Core-Mark / McLane style
 * invoices do not go through photo OCR.
 */
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

function isPdfBuffer(buffer, mediaType = "") {
  const type = String(mediaType || "").toLowerCase();
  if (type.includes("pdf")) return true;
  const head = Buffer.isBuffer(buffer) ? buffer.subarray(0, 5).toString("latin1") : "";
  return head.startsWith("%PDF");
}

function groupLines(items, rowIndex, colIndex) {
  const rows = new Map();
  for (const item of items || []) {
    if (!item?.str) continue;
    const row = Math.round(item.transform[rowIndex]);
    const col = item.transform[colIndex];
    if (!rows.has(row)) rows.set(row, []);
    rows.get(row).push({ col, str: item.str });
  }
  return [...rows.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, cells]) =>
      cells
        .sort((a, b) => a.col - b.col)
        .map((cell) => cell.str)
        .join("")
        .replace(/[ \t]+/g, " ")
        .trim()
    )
    .filter(Boolean);
}

function scoreLines(lines) {
  let hits = 0;
  for (const line of lines) {
    if (/^\d{4,8}\s+\d{8,14}\s+\d+\s+(BX|EA|CS|CT|PK|DL|RL)\b/i.test(line)) hits += 1;
    else if (line.length >= 24) hits += 0.05;
  }
  return hits;
}

export function isPdfUpload(mediaType, buffer) {
  return isPdfBuffer(buffer, mediaType);
}

export async function extractPdfPageLines(buffer, { timeoutMs = 15000 } = {}) {
  let loadingTask;
  let pdf;
  const work = (async () => {
    const src = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const data = Buffer.isBuffer(src) ? Uint8Array.from(src) : src;
    loadingTask = getDocument({
      data,
      disableWorker: true,
      isEvalSupported: false,
      useSystemFonts: true,
    });
    pdf = await loadingTask.promise;
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n += 1) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      const byX = groupLines(content.items, 4, 5);
      const byY = groupLines(content.items, 5, 4);
      const lines = scoreLines(byX) >= scoreLines(byY) ? byX : byY;
      pages.push({ page: n, lines });
    }
    return {
      page_count: pdf.numPages,
      pages,
      text: pages.map((page) => page.lines.join("\n")).join("\n"),
    };
  })();
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          try {
            loadingTask?.destroy?.();
            pdf?.destroy?.();
          } catch {
            /* ignore */
          }
          const err = new Error("PDF text extract timed out");
          err.name = "TimeoutError";
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } catch (err) {
    work.catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function pdfHasSelectableText(extracted) {
  const text = String(extracted?.text || "").replace(/\s+/g, " ").trim();
  if (text.length >= 80) return true;
  const lines = (extracted?.pages || []).flatMap((page) => page.lines || []);
  return lines.some((line) => /^\d{4,8}\s+\d{8,14}\b/.test(line));
}

/**
 * Rasterize scanned PDF pages to JPEG so Vision can read each page the same
 * way the website reads a stack of invoice photos.
 */
export async function renderPdfPageJpegs(buffer, { maxPages = 20, scale = 1.75, timeoutMs = 60000 } = {}) {
  let loadingTask;
  let pdf;
  const work = (async () => {
    const { createCanvas } = await import("@napi-rs/canvas");
    const src = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const data = Buffer.isBuffer(src) ? Uint8Array.from(src) : src;
    loadingTask = getDocument({
      data,
      disableWorker: true,
      isEvalSupported: false,
      useSystemFonts: true,
    });
    pdf = await loadingTask.promise;
    const limit = Math.min(pdf.numPages, Math.max(1, maxPages));
    const pages = [];
    for (let n = 1; n <= limit; n += 1) {
      const page = await pdf.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const fit = Math.min(scale, 1600 / Math.max(base.width, 1));
      const viewport = page.getViewport({ scale: fit });
      const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
      await page.render({ canvas, viewport }).promise;
      pages.push({
        page: n,
        mediaType: "image/jpeg",
        base64: canvas.toBuffer("image/jpeg", 0.82).toString("base64"),
      });
    }
    return pages;
  })();
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          try {
            loadingTask?.destroy?.();
            pdf?.destroy?.();
          } catch {
            /* ignore */
          }
          const err = new Error("PDF page render timed out");
          err.name = "TimeoutError";
          reject(err);
        }, timeoutMs);
      }),
    ]);
  } catch (err) {
    work.catch(() => {});
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

