/**
 * Import published vape GTINs from official US state vapor directories.
 * Go-UPC cannot search by name. These CSVs/XLSX files list manufacturer-certified
 * barcodes. Invalid GTINs and nicotine pouches are skipped. Codes are not invented.
 */
import { inflateRawSync } from "zlib";
import { query } from "../lib/db.js";
import { isValidGtin, normalizeGtin } from "../lib/gtin.js";
import { normalizeName } from "../db/generateConvenienceCatalog.js";
import { extractSize } from "../services/sizeExtractorService.js";
import { inferDeviceType, parseNicotineMgPerMl, parseVapeMetadata, isVapeProduct } from "../lib/vapeMeta.js";
import { primaryFlavorFrom } from "../lib/flavorCanonical.js";

const UA = "InvoiceOCR/1.0 (vape-directory-harvest; convenience catalog)";

function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (q && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else q = !q;
    } else if (ch === "," && !q) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function fromDirectoryRow({ upc, item_name, brand, flavor, categoryLabel, source }) {
  const code = normalizeGtin(upc);
  if (!isValidGtin(code)) return null;
  const blob = `${brand || ""} ${item_name || ""} ${categoryLabel || ""} ${flavor || ""}`;
  if (/\b(pouch|snus|\bzyn\b|alternative nicotine|modern herb|half bak|cannabis|delta[- ]?[89]|hemp 4|grizzly)\b/i.test(blob)) {
    return null;
  }
  const looksVapor = /\b(vapor|vape|e-?cig|e-?liquid|disposable|pod|cartridge|device|mod|nicotine)\b/i.test(blob);
  if (!looksVapor && !isVapeProduct({ item_name, brand, category: "Vapes" })) return null;
  const row = {
    upc: code,
    item_name: String(item_name || brand || "Vape").slice(0, 240),
    brand: String(brand || item_name || "Vape").split(",")[0].trim().slice(0, 80),
    description: [categoryLabel, flavor].filter(Boolean).join(" · ") || null,
    pack_size: null,
    category: "Vapes",
    source,
    weight: 22,
    name_normalized: normalizeName(item_name || ""),
    flavor: flavor && !/^n\/?a$|^none$/i.test(flavor) ? flavor : primaryFlavorFrom({ item_name, brand }) || "original",
  };
  const meta = parseVapeMetadata({ ...row, category: categoryLabel, item_name: `${item_name} ${categoryLabel}` });
  return {
    ...row,
    ...meta,
    device_type:
      inferDeviceType({ ...row, category: categoryLabel, item_name: `${item_name} ${categoryLabel}` }) || meta.device_type,
    nicotine_strength_mg: meta.nicotine_strength_mg ?? parseNicotineMgPerMl(blob),
    original_flavor: flavor && !/^n\/?a$|^none$/i.test(flavor) ? flavor : row.flavor,
    size: meta.size || extractSize(item_name),
  };
}

async function upsertVape(row) {
  const size = row.size || extractSize(row.item_name);
  await query(
    `INSERT INTO upc_database (
       upc, item_name, brand, description, pack_size, size, category, source, weight, name_normalized,
       flavor, original_flavor, size_value, size_unit, nicotine_strength_mg, device_type,
       validation_status, validated_at
     )
     VALUES ($1,$2,$3,$4,$5,$6,'Vapes',$7,$8,$9,$10,$11,$12,$13,$14,$15,'valid', NOW())
     ON CONFLICT (upc) DO UPDATE SET
       item_name = CASE
         WHEN upc_database.source IN ('user_correction') THEN upc_database.item_name
         ELSE EXCLUDED.item_name
       END,
       brand = COALESCE(EXCLUDED.brand, upc_database.brand),
       description = COALESCE(EXCLUDED.description, upc_database.description),
       size = COALESCE(upc_database.size, EXCLUDED.size),
       category = 'Vapes',
       flavor = COALESCE(EXCLUDED.flavor, upc_database.flavor),
       nicotine_strength_mg = COALESCE(EXCLUDED.nicotine_strength_mg, upc_database.nicotine_strength_mg),
       device_type = COALESCE(EXCLUDED.device_type, upc_database.device_type),
       weight = GREATEST(upc_database.weight, 22),
       source = CASE
         WHEN upc_database.source IN ('user_correction','seed','go_upc') THEN upc_database.source
         ELSE EXCLUDED.source
       END,
       validation_status = CASE
         WHEN COALESCE(upc_database.validation_status,'') = 'rejected' THEN upc_database.validation_status
         ELSE 'valid'
       END,
       validated_at = NOW()`,
    [
      row.upc,
      row.item_name,
      row.brand,
      row.description,
      row.pack_size,
      size,
      row.source,
      row.weight || 22,
      row.name_normalized,
      row.flavor || "original",
      row.original_flavor,
      row.size_value,
      row.size_unit,
      row.nicotine_strength_mg,
      row.device_type,
    ]
  );
}

async function ingest(row, seen) {
  if (!row || seen.has(row.upc)) return false;
  seen.add(row.upc);
  await upsertVape(row);
  return true;
}

export async function pullNcdor(seen) {
  const url =
    process.env.NCDOR_VAPE_CSV ||
    "https://files.nc.gov/dor/2026-08/ApprovedVaporProducts%2007.30.2026.csv";
  const text = await (await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(60000) })).text();
  const lines = text.split(/\r?\n/).filter(Boolean);
  const header = lines.shift() || "";
  if (!/upc|sku/i.test(header)) throw new Error("NCDOR CSV missing UPC header");
  let imported = 0;
  for (const line of lines) {
    const cols = parseCsvLine(line);
    if (await ingest(fromDirectoryRow({
      upc: cols[0],
      brand: cols[2] || cols[1],
      item_name: cols[3],
      categoryLabel: cols[4],
      flavor: cols[5],
      source: "ncdor",
    }), seen)) imported += 1;
  }
  process.stdout.write(`  ncdor imported=${imported} seen=${seen.size}\n`);
  return imported;
}

export async function pullWisconsin(seen) {
  const url =
    "https://ww2.revenue.wi.gov/WebServicesPublicWeb/rest/vape/all?search=&rn_low=0&rn_high=2147483647&sort=0&csv=true";
  const text = await (await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(90000) })).text();
  const lines = text.split(/\r?\n/).filter(Boolean);
  const header = parseCsvLine(lines.shift() || "");
  const idx = Object.fromEntries(header.map((name, i) => [name.toLowerCase(), i]));
  let imported = 0;
  for (const line of lines) {
    const cols = parseCsvLine(line);
    const name = cols[idx.productdescription] || cols[idx.product] || cols[3] || "";
    const brand = cols[idx.brandname] || cols[idx.brand] || cols[2] || "";
    if (/\[REMOVED\]/i.test(`${brand} ${name}`)) continue;
    if (await ingest(fromDirectoryRow({
      upc: cols[idx.upc] || cols[0],
      brand,
      item_name: name,
      categoryLabel: "Vapor Product",
      flavor: null,
      source: "wisconsin_dor",
    }), seen)) imported += 1;
  }
  process.stdout.write(`  wisconsin imported=${imported} seen=${seen.size}\n`);
  return imported;
}

function zipFindEocd(buf) {
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  throw new Error("not a zip");
}

function zipReadFile(buf, wanted) {
  const eocd = zipFindEocd(buf);
  let p = buf.readUInt32LE(eocd + 16);
  const cdEnd = p + buf.readUInt32LE(eocd + 12);
  while (p < cdEnd) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const comp = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const fname = buf.slice(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
    if (fname !== wanted) continue;
    const lName = buf.readUInt16LE(localOff + 26);
    const lExtra = buf.readUInt16LE(localOff + 28);
    const data = buf.slice(localOff + 30 + lName + lExtra, localOff + 30 + lName + lExtra + comp);
    if (method === 0) return data;
    if (method === 8) return inflateRawSync(data);
    throw new Error(`zip method ${method}`);
  }
  throw new Error(`zip missing ${wanted}`);
}

function decodeXmlEntities(value) {
  return String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

export function parseXlsxSheet(buf) {
  const ssXml = zipReadFile(buf, "xl/sharedStrings.xml").toString("utf8");
  const shared = [];
  for (const si of ssXml.split(/<si[ >]/).slice(1)) {
    const texts = [...si.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => decodeXmlEntities(m[1]));
    shared.push(texts.join(""));
  }
  const sheet = zipReadFile(buf, "xl/worksheets/sheet1.xml").toString("utf8");
  const rows = [];
  for (const rowXml of sheet.split(/<row[\s>]/).slice(1)) {
    const cells = [];
    for (const cell of rowXml.matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = cell[1];
      const body = cell[2];
      const ref = (attrs.match(/\br="([A-Z]+)(\d+)"/) || [])[1];
      const col = ref ? ref.split("").reduce((n, ch) => n * 26 + (ch.charCodeAt(0) - 64), 0) - 1 : cells.length;
      const v = (body.match(/<v>([^<]*)<\/v>/) || [])[1] || "";
      const isShared = /\bt="s"/.test(attrs);
      cells[col] = isShared ? shared[Number(v)] || "" : decodeXmlEntities(v);
    }
    rows.push(cells.map((c) => c || ""));
  }
  return rows;
}

export async function pullLouisiana(seen) {
  const url = "https://atc.louisiana.gov/media/51qow4ja/vape_directory-august-2026.xlsx";
  const buf = Buffer.from(await (await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(90000) })).arrayBuffer());
  const table = parseXlsxSheet(buf);
  let header = null;
  const rows = [];
  for (const r of table) {
    const joined = r.join("|").toLowerCase();
    if (!header && joined.includes("sku") && joined.includes("product")) {
      header = r;
      continue;
    }
    if (!header) continue;
    const rec = {};
    header.forEach((key, i) => {
      rec[key] = r[i] || "";
    });
    rows.push(rec);
  }
  let imported = 0;
  for (const rec of rows) {
    const type = rec["Product Type"] || "";
    if (/alternative nicotine|vape manufacturer/i.test(type)) continue;
    if (!/vapor/i.test(type)) continue;
    if (await ingest(fromDirectoryRow({
      upc: rec["SKU No."],
      brand: rec["Manufacturer Name"],
      item_name: rec["Product Name"],
      categoryLabel: type,
      flavor: null,
      source: "louisiana_atc",
    }), seen)) imported += 1;
  }
  process.stdout.write(`  louisiana imported=${imported} seen=${seen.size}\n`);
  return imported;
}

export async function pullManufacturerJsonLd(seen) {
  const pages = [
    "https://www.juul.com/",
    "https://www.vuse.com/",
    "https://www.njoy.com/",
    "https://www.smok.com/",
    "https://www.vaporesso.com/",
    "https://www.geekvape.com/",
  ];
  let imported = 0;
  for (const url of pages) {
    try {
      const html = await (await fetch(url, {
        headers: { "User-Agent": UA, Accept: "text/html" },
        signal: AbortSignal.timeout(20000),
      })).text();
      const blocks = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
      for (const block of blocks) {
        let data;
        try {
          data = JSON.parse(block[1]);
        } catch {
          continue;
        }
        const nodes = Array.isArray(data) ? data : data["@graph"] || [data];
        for (const node of nodes) {
          const gtin = node.gtin13 || node.gtin12 || node.gtin || node.gtin14;
          if (!gtin || !node.name) continue;
          if (await ingest(fromDirectoryRow({
            upc: gtin,
            brand: node.brand?.name || node.brand || new URL(url).hostname,
            item_name: node.name,
            categoryLabel: "Vapor Product",
            flavor: null,
            source: "manufacturer_jsonld",
          }), seen)) imported += 1;
        }
      }
    } catch (err) {
      console.warn(`manufacturer ${url}: ${err.message}`);
    }
  }
  process.stdout.write(`  manufacturer json-ld imported=${imported}\n`);
  return imported;
}

export async function harvestStateDirectories(seen) {
  let imported = 0;
  for (const [name, fn] of [
    ["ncdor", pullNcdor],
    ["wisconsin", pullWisconsin],
    ["louisiana", pullLouisiana],
    ["manufacturer_jsonld", pullManufacturerJsonLd],
  ]) {
    try {
      imported += await fn(seen);
    } catch (err) {
      console.warn(`${name}: ${err.message}`);
    }
  }
  return imported;
}
