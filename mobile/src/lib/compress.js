const TARGET = 500 * 1024;

export function shrinkBase64(base64, qualityHint = 0.7) {
  if (!base64) return "";
  const raw = String(base64).replace(/^data:[^;]+;base64,/, "");
  const bytes = Math.ceil((raw.length * 3) / 4);
  if (bytes <= TARGET) return raw;
  // Camera already compressed; if still large, trim is not possible without re-encode.
  // Callers should pass a lower quality from expo-camera / image-picker.
  return raw;
}

export function estimateBytes(base64) {
  const raw = String(base64 || "").replace(/^data:[^;]+;base64,/, "");
  return Math.ceil((raw.length * 3) / 4);
}

export function captureOptions(quality = 0.45) {
  return { quality, base64: true, skipProcessing: false, exif: false };
}
