/**
 * Classify vape catalog rows and parse nicotine / device / puff metadata.
 * Never invents GTINs. Puff↔ml math is device-family approximate.
 *
 * Keep this tight: "puff bar" protein snacks, Rauch juice bars, smoked (fumé)
 * grocery, and "Enjoy" (false njoy) must never become category Vapes.
 */

const DISPOSABLE =
  /\b(disposable|bc5000|os5000|bm600|5000\s*puffs?|6000\s*puffs?|8000\s*puffs?|10000\s*puffs?|elf\s*bar|lost\s*mary|geek\s*bar|hyde\s*(edge|plus)|breeze\s*(pro|plus)|flum\s*float|fume\s*(extra|ultra)|funky\s*republic|vozol)\b/i;
const POD = /\b(juul|njoy\s*(ace|pods?)|vuse|pods?|pod\s*pack|closed\s*pod|refillable\s*pod|e-?liquid\s*pod)\b/i;
const CARTRIDGE = /\b(cartridge|e-?liquid\s*cartridge)\b/i;
const ELIQUID = /\b(e-?liquid|eliquid|vape\s*juice|nic\s*salt|nicotine\s*salt|shortfill|10\s*ml)\b/i;
const DEVICE = /\b(geekvape|vaporesso|voopoo|mod\b|kit\b|l200|aegis|caliburn|nord|drag|suorin|innokin)\b/i;

export const VAPE_DEVICE_TYPES = ["disposable", "pod", "cartridge", "mod", "e_liquid", "device"];

const NEGATIVE =
  /\b(belfonte|self-?rising|self-?serve|vapeur|steam\b|almond\s*breeze|febreze|febreeze|fabreeze|protein\s*puff|puff\s*pastry|puff\s*bar\s*(cookie|brownie|protein|strawberry\s*built|rice|crackle)|hot-?dogs?|gloves|ear\s*plugs|rice\s*puff|built\s*puff|built\s*bar|promix|carman|juice\s*ice\s*bars?|juice\s*bars?|smoothie|saumon|salmon|lardons|maquereaux|mackerel|marshmallow|guimauve|inflable|inflatable|welch'?s|carrefour|delpeyrat|general\s*mills|reeses?|enjoy\s+(life|mix|your)|filets?\s+de|grizzly\s*pouch|nicotine\s*pouches?|\bsnus\b|\bzyn\b|alternative\s*nicotine|modern\s*herb|half\s*bak|delta[- ]?[89]|cannabis|\bhemp\s*4\b)\b/i;

/** Real device / liquid brands. Generic "puff bar" and bare "njoy"/"flum"/"bang" are excluded. */
const POSITIVE =
  /\b(elf\s*bars?|elfbar|elfliq|lost\s*mary|lostmary|geek\s*bars?|geekbar|geekvape|\bjuul\b|hyde\s*(edge|plus|n-?bar|iq|range)|breeze\s*(pro|plus|prime|elite)|vaporesso|voopoo|caliburn|flum\s*float|foger|e-?cig(?:arette)?s?|e-?liquids?|eliquids?|nic(?:otine)?\s*salts?|disposable\s*vapes?|vape\s*(juice|pen|pod|device|kit|liquid)|pod\s*system|bc5000|os5000|bm600|elux|vuse|njoy\s*(ace|pods?|daily)|pod\s*salt|bar\s*juice|ivg\s*salt|88\s*vapes?|funky\s*republic|raz\s*bar|fume\s*(extra|ultra)|mr\.?\s*fog|naked\s*100|dinner\s*lady|vampire\s*vape|ske\s*crystal|meloso|vozol|hayati|suorin|innokin|aspire\s*(nautilus|pockex)|smok\s*(nord|novo|rpm)|relx|uwell|puff\s*count|nicotine\s*strength|electronic\s*cigarettes?)\b/i;

export function foldVape(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function isVapeProduct(product) {
  const blob = foldVape(
    `${product?.item_name || ""} ${product?.brand || ""} ${product?.description || ""}`
  );
  if (!blob) return false;
  if (NEGATIVE.test(blob)) return false;
  if (POSITIVE.test(blob)) return true;
  const category = String(product?.category || "").trim();
  if (/^vapes?$/i.test(category) && product?.device_type && !NEGATIVE.test(blob)) return true;
  return false;
}

export function inferDeviceType(product) {
  const blob = foldVape(`${product?.item_name || ""} ${product?.brand || ""} ${product?.description || ""} ${product?.category || ""}`);
  if (CARTRIDGE.test(blob) && !DISPOSABLE.test(blob)) return "cartridge";
  if (ELIQUID.test(blob) && !DISPOSABLE.test(blob) && !POD.test(blob)) return "e_liquid";
  if (POD.test(blob) && !DISPOSABLE.test(blob)) return "pod";
  if (/\bmod\b/.test(blob) && !DISPOSABLE.test(blob)) return "mod";
  if (DEVICE.test(blob) && !DISPOSABLE.test(blob) && !POD.test(blob)) return "device";
  if (DISPOSABLE.test(blob)) return "disposable";
  if (/\bpuffs?\b/.test(blob) && (POSITIVE.test(blob) || /vapes?/i.test(String(product?.category || "")))) return "disposable";
  if (/\bdevice\b/.test(blob)) return "device";
  return null;
}

/**
 * Device model code printed on the box: BC5000, OS5000, MT35000, TE6000, BM600.
 * Two rows with different model codes are different SKUs even when brand and
 * flavor agree, so the matcher must not swap one for the other.
 */
export function parseVapeModelCode(text) {
  const blob = foldVape(text);
  const named = blob.match(/\b(bc|os|mt|te|bm|af|mo|bp|sw|ql)\s?-?\s?(\d{3,5})\b/);
  if (named) return `${named[1]}${named[2]}`;
  return null;
}

/** Zero-nicotine SKUs are a separate product from the nicotine version. */
export function isZeroNicotine(text) {
  const blob = foldVape(text);
  if (/\b(zero|0)\s*(mg|%)?\s*nicotine\b/.test(blob)) return true;
  if (/\bnicotine\s*free\b/.test(blob)) return true;
  if (/\b0\s*mg\/?m?l?\b/.test(blob) && /nicotine|vape|e-?liquid/.test(blob)) return true;
  return false;
}

export function parseNicotineMgPerMl(text) {
  const blob = String(text || "");
  const percent = blob.match(/(\d+(?:\.\d+)?)\s*%/);
  if (percent) {
    const n = Number(percent[1]);
    if (n > 0 && n <= 10) return Math.round(n * 10 * 100) / 100;
  }
  const mgml = blob.match(/(\d+(?:\.\d+)?)\s*mg(?:\s*\/\s*ml|\s*per\s*ml)?\b/i);
  if (mgml) {
    const n = Number(mgml[1]);
    if (n > 0 && n <= 80) return n;
  }
  const mgG = blob.match(/(\d+(?:\.\d+)?)\s*mg\/g/i);
  if (mgG) {
    const n = Number(mgG[1]);
    if (n > 0 && n <= 80) return n;
  }
  return null;
}

/**
 * Nicotine strength in mg/ml when the label actually states one, including a
 * stated 0mg. parseNicotineMgPerMl treats 0 as "unknown"; e-liquid lines differ
 * only by strength, so 0mg and 3mg have to stay distinguishable.
 */
export function parseStatedNicotineMg(text) {
  const blob = foldVape(text);
  const percent = blob.match(/(\d+(?:\.\d+)?)\s*%/);
  if (percent) {
    const n = Number(percent[1]);
    if (n >= 0 && n <= 10) return Math.round(n * 10 * 100) / 100;
  }
  const mg = blob.match(/(\d+(?:\.\d+)?)\s*mg\b/);
  if (mg) {
    const n = Number(mg[1]);
    if (n >= 0 && n <= 80) return n;
  }
  return null;
}

/** Bottle / pod volume in ml when stated. 30ml and 120ml are different SKUs. */
export function parseBottleMl(text) {
  const match = foldVape(text).match(/(\d+(?:\.\d+)?)\s*ml\b/);
  if (!match) return null;
  const n = Number(match[1]);
  if (n > 0 && n <= 500) return n;
  return null;
}

export function parsePuffCount(text) {
  const match = String(text || "").match(/(\d{3,5})\s*puffs?/i);
  if (!match) return null;
  const n = Number(match[1]);
  if (n >= 200 && n <= 50000) return n;
  return null;
}

export function parseVapeSize(product) {
  const blob = `${product?.item_name || ""} ${product?.pack_size || ""} ${product?.size || ""} ${product?.description || ""}`;
  const puffs = parsePuffCount(blob);
  if (puffs) return { amount: puffs, unit: "puffs", formatted: `${puffs} puffs` };
  const ml = blob.match(/(\d+(?:\.\d+)?)\s*ml\b/i);
  if (ml) {
    const n = Number(ml[1]);
    if (n > 0 && n <= 200) return { amount: n, unit: "ml", formatted: `${n}ml` };
  }
  const ct = blob.match(/\b(\d+)\s*(?:ct|pk|pods?|pack)\b/i);
  if (ct) {
    const n = Number(ct[1]);
    if (n >= 2 && n <= 20) return { amount: n, unit: "ct", formatted: `${n}ct` };
  }
  return null;
}

export function parseVapeMetadata(product) {
  const blob = `${product?.item_name || ""} ${product?.brand || ""} ${product?.description || ""} ${product?.pack_size || ""} ${product?.size || ""}`;
  const specs = Array.isArray(product?.specs) ? product.specs : [];
  const specText = specs.map((pair) => `${pair?.[0] || ""} ${pair?.[1] || ""}`).join(" ");
  const nicotine_strength_mg =
    parseNicotineMgPerMl(`${blob} ${specText}`) ??
    (product?.nicotine_strength_mg != null ? Number(product.nicotine_strength_mg) : null);
  const device_type = product?.device_type || inferDeviceType({ ...product, description: `${product?.description || ""} ${specText}` });
  const sized = parseVapeSize({ ...product, description: `${product?.description || ""} ${specText}` });
  return {
    nicotine_strength_mg: Number.isFinite(nicotine_strength_mg) ? nicotine_strength_mg : null,
    device_type: VAPE_DEVICE_TYPES.includes(device_type) ? device_type : null,
    size: sized?.formatted || product?.size || null,
    size_value: sized?.amount ?? null,
    size_unit: sized?.unit || null,
    category: "Vapes",
  };
}

/** BC5000-family: 13ml fluid ≈ 5000 puffs. Documented approximation, not a beverage pack. */
export const PUFFS_PER_ML = 5000 / 13;
export const ML_PER_PUFF = 13 / 5000;

/** 3mg/ml = 0.3%, 5mg/ml = 0.5%, 50mg/ml = 5%. */
export function nicotinePercentToMgml(percent) {
  const n = Number(percent);
  if (!Number.isFinite(n) || n <= 0 || n > 10) return null;
  return Math.round(n * 10 * 100) / 100;
}

export function nicotineMgmlToPercent(mgml) {
  const n = Number(mgml);
  if (!Number.isFinite(n) || n <= 0 || n > 80) return null;
  return Math.round(n * 10) / 100;
}
