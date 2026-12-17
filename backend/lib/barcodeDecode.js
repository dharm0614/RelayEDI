/**
 * 1D barcode decode (EAN/UPC) via ZXing WASM.
 * Tries the original bytes, then 90° rotations and a 2× upscale of JPEG/PNG pixels.
 */
import { readFile } from "fs/promises";
import { fileURLToPath } from "url";
import path from "path";
import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { isValidGtin, normalizeGtin } from "./gtin.js";

const READER_FORMATS = ["EAN13", "EAN8", "UPCA", "UPCE", "ITF"];
const MAX_PIXELS = 4_000_000;

let prepared = false;
let readBarcodesFn = null;

function readerWasmFile(file) {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), "../node_modules/zxing-wasm/dist/reader", file);
}

export function rotateRgba90(src, width, height) {
  const dest = new Uint8ClampedArray(src.length);
  const nw = height;
  const nh = width;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const si = (y * width + x) * 4;
      const nx = height - 1 - y;
      const ny = x;
      const di = (ny * nw + nx) * 4;
      dest[di] = src[si];
      dest[di + 1] = src[si + 1];
      dest[di + 2] = src[si + 2];
      dest[di + 3] = src[si + 3];
    }
  }
  return { data: dest, width: nw, height: nh };
}

export function upscaleRgba(src, width, height, scale = 2) {
  const factor = Math.max(1, Number(scale) || 2);
  if (width * height * factor * factor > MAX_PIXELS) return { data: src, width, height };
  const nw = width * factor;
  const nh = height * factor;
  const dest = new Uint8ClampedArray(nw * nh * 4);
  for (let y = 0; y < nh; y += 1) {
    for (let x = 0; x < nw; x += 1) {
      const si = (Math.floor(y / factor) * width + Math.floor(x / factor)) * 4;
      const di = (y * nw + x) * 4;
      dest[di] = src[si];
      dest[di + 1] = src[si + 1];
      dest[di + 2] = src[si + 2];
      dest[di + 3] = src[si + 3];
    }
  }
  return { data: dest, width: nw, height: nh };
}

export function decodeRaster(buffer) {
  if (!buffer?.length) return null;
  const head = Buffer.from(buffer.subarray(0, 8));
  try {
    if (head[0] === 0xff && head[1] === 0xd8) {
      const raw = jpeg.decode(Buffer.from(buffer), { maxMemoryUsageInMB: 64, maxResolutionInMP: 12 });
      return { data: new Uint8ClampedArray(raw.data), width: raw.width, height: raw.height };
    }
    if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) {
      const png = PNG.sync.read(Buffer.from(buffer));
      return { data: new Uint8ClampedArray(png.data), width: png.width, height: png.height };
    }
  } catch {
    return null;
  }
  return null;
}

export function decodeVariants(raster) {
  if (!raster?.data) return [];
  const out = [{ raster, label: "orig" }];
  let rotated = raster;
  for (const turn of [90, 180, 270]) {
    rotated = rotateRgba90(rotated.data, rotated.width, rotated.height);
    out.push({ raster: rotated, label: `rot${turn}` });
  }
  if (raster.width * raster.height * 4 <= MAX_PIXELS) {
    const scaled = upscaleRgba(raster.data, raster.width, raster.height, 2);
    out.push({ raster: scaled, label: "upscale2" });
    const scaled90 = rotateRgba90(scaled.data, scaled.width, scaled.height);
    out.push({ raster: scaled90, label: "upscale2_rot90" });
  }
  return out;
}

function gtinFromZxingText(text) {
  const upc = normalizeGtin(String(text || "").replace(/\s+/g, ""));
  return upc && isValidGtin(upc) && upc.length >= 8 ? upc : null;
}

async function loadReader() {
  if (readBarcodesFn) return readBarcodesFn;
  const mod = await import("zxing-wasm/reader");
  if (!prepared) {
    const wasmBinary = await readFile(readerWasmFile("zxing_reader.wasm"));
    await mod.prepareZXingModule({
      overrides: {
        wasmBinary,
        instantiateWasm: async (imports, successCallback) => {
          const { instance } = await WebAssembly.instantiate(wasmBinary, imports);
          successCallback(instance);
          return instance.exports;
        },
      },
    });
    prepared = true;
  }
  readBarcodesFn = mod.readBarcodes;
  return readBarcodesFn;
}

async function zxingRead(input) {
  const readBarcodes = await loadReader();
  const results = await readBarcodes(input, {
    tryHarder: true,
    formats: READER_FORMATS,
    maxNumberOfSymbols: 4,
  });
  const codes = [];
  for (const row of results || []) {
    const upc = gtinFromZxingText(row.text);
    if (upc) codes.push({ upc, format: row.format || "EANUPC", text: row.text });
  }
  return codes;
}

export async function decodeBarcodeFromBuffer(buffer) {
  const log = { attempted: 0, succeeded: 0, codes: [], variants: [] };
  if (!buffer?.length) return log;
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);

  log.attempted += 1;
  log.variants.push("bytes");
  try {
    const fromBytes = await zxingRead(bytes);
    if (fromBytes.length) {
      log.succeeded += 1;
      log.codes.push(...fromBytes);
      return log;
    }
  } catch {
    /* try raster variants */
  }

  const raster = decodeRaster(bytes);
  if (!raster) return log;
  for (const variant of decodeVariants(raster)) {
    log.attempted += 1;
    log.variants.push(variant.label);
    try {
      const found = await zxingRead({
        data: variant.raster.data,
        width: variant.raster.width,
        height: variant.raster.height,
        colorSpace: "srgb",
      });
      if (found.length) {
        log.succeeded += 1;
        log.codes.push(...found);
        return log;
      }
    } catch {
      /* next variant */
    }
  }
  return log;
}
