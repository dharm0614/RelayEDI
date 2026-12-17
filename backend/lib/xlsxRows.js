/**
 * Minimal XLSX → row objects parser (shared strings + first worksheet).
 * Avoids a SheetJS dependency for distributor item imports and sell sheets.
 */
import zlib from "zlib";

function decodeXml(value) {
  return String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function unzipXmlMembers(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  const files = new Map();
  let i = 0;
  while (i < buf.length - 30) {
    if (buf.readUInt32LE(i) !== 0x04034b50) {
      i += 1;
      continue;
    }
    const method = buf.readUInt16LE(i + 8);
    const flags = buf.readUInt16LE(i + 6);
    let compSize = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26);
    const extraLen = buf.readUInt16LE(i + 28);
    const name = buf.slice(i + 30, i + 30 + nameLen).toString("utf8").replace(/\\/g, "/");
    const dataStart = i + 30 + nameLen + extraLen;
    if ((flags & 0x8) && compSize === 0) {
      const descriptor = buf.indexOf(Buffer.from("PK\x07\x08"), dataStart);
      if (descriptor > dataStart) compSize = descriptor - dataStart;
    }
    const data = buf.slice(dataStart, dataStart + compSize);
    if (name && !name.endsWith("/")) {
      try {
        const out = method === 8 ? zlib.inflateRawSync(data) : Buffer.from(data);
        files.set(name, out.toString("utf8"));
      } catch {
        /* skip a broken zip member */
      }
    }
    i = dataStart + Math.max(compSize, 1);
  }
  return files;
}

function parseSharedStrings(xml) {
  const strings = [];
  const siRe = /<si[\s>][\s\S]*?<\/si>/g;
  let block;
  while ((block = siRe.exec(String(xml || "")))) {
    const parts = [];
    const tRe = /<t[^>]*xml:space="preserve"[^>]*>([\s\S]*?)<\/t>|<t[^>]*>([\s\S]*?)<\/t>/g;
    let t;
    while ((t = tRe.exec(block[0]))) {
      parts.push(decodeXml(t[1] != null ? t[1] : t[2] || ""));
    }
    strings.push(parts.join(""));
  }
  return strings;
}

function colRow(ref) {
  const m = String(ref || "").match(/^([A-Z]+)(\d+)$/i);
  if (!m) return { col: 0, row: 0 };
  let col = 0;
  for (const ch of m[1].toUpperCase()) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col: col - 1, row: Number(m[2]) - 1 };
}

function parseSheetGrid(xml, shared) {
  const grid = [];
  const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^/][^>]*)\/>/g;
  let match;
  while ((match = cellRe.exec(String(xml || "")))) {
    const attrs = match[1] || match[3] || "";
    const inner = match[2] || "";
    const ref = (attrs.match(/\br="([^"]+)"/) || [])[1];
    if (!ref) continue;
    const type = (attrs.match(/\bt="([^"]+)"/) || [])[1];
    const { col, row } = colRow(ref);
    let value = "";
    if (type === "s") {
      const v = (inner.match(/<v[^>]*>([\s\S]*?)<\/v>/) || [])[1];
      value = shared[Number(v)] || "";
    } else if (type === "inlineStr") {
      value = decodeXml((inner.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1] || "");
    } else if (type === "b") {
      value = (inner.match(/<v[^>]*>([\s\S]*?)<\/v>/) || [])[1] === "1" ? "TRUE" : "FALSE";
    } else {
      value = decodeXml((inner.match(/<v[^>]*>([\s\S]*?)<\/v>/) || [])[1] || "");
    }
    if (!grid[row]) grid[row] = [];
    grid[row][col] = value;
  }
  return grid;
}

export function parseXlsxRows(buffer) {
  const files = unzipXmlMembers(buffer);
  const shared = parseSharedStrings(files.get("xl/sharedStrings.xml") || "");
  const sheetName =
    [...files.keys()].find((name) => /^xl\/worksheets\/sheet1\.xml$/i.test(name)) ||
    [...files.keys()].find((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name));
  if (!sheetName) return [];
  const grid = parseSheetGrid(files.get(sheetName) || "", shared);
  const header = (grid[0] || []).map((cell) => String(cell || "").trim());
  if (!header.some(Boolean)) return [];
  return grid
    .slice(1)
    .filter((row) => Array.isArray(row) && row.some((cell) => String(cell || "").trim()))
    .map((row) => {
      const obj = {};
      header.forEach((key, i) => {
        if (key) obj[key] = row[i] == null ? "" : String(row[i]);
      });
      return obj;
    });
}

export function looksLikeXlsx(buffer, filename = "") {
  if (/\.xlsx$/i.test(String(filename || ""))) return true;
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b;
}
