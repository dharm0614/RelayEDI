const MAX_EDGE = 1600;
const TARGET_BYTES = 450 * 1024;
const PREPARE_CONCURRENCY = 3;

function canvasToBlob(canvas, quality) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/jpeg", quality);
  });
}

async function drawToCanvas(file) {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close?.();
      return canvas;
    } catch {
      // Fall through to Image().
    }
  }

  const image = await new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read that photo."));
    };
    img.src = url;
  });
  const scale = Math.min(1, MAX_EDGE / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function prepareUploadFile(file) {
  if (!file) return file;
  const type = String(file.type || "").toLowerCase();
  const name = String(file.name || "").toLowerCase();
  const isImage = type.startsWith("image/") || /\.(jpe?g|png|webp|gif)$/.test(name);
  if (!isImage || type.includes("tiff") || name.endsWith(".pdf")) return file;
  if (file.size <= TARGET_BYTES && (type === "image/jpeg" || type === "image/jpg")) return file;

  try {
    const canvas = await drawToCanvas(file);
    let quality = 0.72;
    let blob = await canvasToBlob(canvas, quality);
    while (blob && blob.size > TARGET_BYTES && quality > 0.4) {
      quality -= 0.1;
      blob = await canvasToBlob(canvas, quality);
    }
    if (!blob) return file;
    return new File([blob], file.name?.replace(/\.[^.]+$/, "") + ".jpg" || "invoice.jpg", {
      type: "image/jpeg",
      lastModified: Date.now(),
    });
  } catch {
    return file;
  }
}

async function mapPool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next;
      next += 1;
      out[index] = await fn(items[index], index);
    }
  }
  if (!items.length) return [];
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, () => worker()));
  return out;
}

export function prepareUploadFiles(files) {
  const list = [...(files || [])].filter(Boolean);
  return mapPool(list, PREPARE_CONCURRENCY, prepareUploadFile);
}
