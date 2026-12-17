const PACK_CODES = "PLBTN|PLBTL|PLBT|PETBTN|GLBTN|NRBTN|NRBT|PET|CAN|CN|BTL|BTN";

const ABBREVS = [
  ["VITAMINWTR", "vitaminwater"],
  ["VITWTR", "vitaminwater"],
  ["VWTR", "vitaminwater"],
  ["SMARTWTR", "smartwater"],
  ["SMTWTR", "smartwater"],
  ["SMWTR", "smartwater"],
  ["GLACEAU", "glaceau"],
  ["GLAC", "glaceau"],
  ["DSANI", "dasani"],
  ["DASANI", "dasani"],
  ["CCOLA", "coca-cola"],
  ["DCOKE", "diet coke"],
  ["COKE", "coca-cola"],
  ["SPRT", "sprite"],
  ["FNTA", "fanta"],
  ["PWRAD", "powerade"],
  ["PWRD", "powerade"],
  ["MTNDEW", "mountain dew"],
  ["MNDEW", "mountain dew"],
  ["MINMAID", "minute maid"],
  ["FRSCA", "fresca"],
  ["TOPCHCO", "topo chico"],
  ["TOPCH", "topo chico"],
  ["BODYARMR", "bodyarmor"],
  ["GTRD", "gatorade"],
  ["AQUAF", "aquafina"],
  ["LIFEWTR", "lifewtr"],
  ["LIFEW", "lifewtr"],
];

function packLabel(code) {
  const pack = String(code || "").toUpperCase();
  if (!pack) return "";
  if (/^C(AN|N)$/.test(pack)) return "can";
  if (pack.startsWith("GL")) return "glass bottle";
  return "plastic bottle";
}

function expandCompactPack(text) {
  const pattern = new RegExp(
    String.raw`\b(\d{1,2}(?:\.\d+)?)(0)?Z\s*(?:(${PACK_CODES}))?\s*(\d+\s*[xX×]\s*\d+|\d+\s*PK)?\b`,
    "gi"
  );
  return text.replace(pattern, (full, size, tenth, pack, count) => {
    if (!pack && !count) return full;
    const oz = tenth ? String(Number(size)) : size;
    const qty = count ? String(count).replace(/\s+/g, "").toLowerCase() : "";
    return [`${oz}oz`, packLabel(pack), qty].filter(Boolean).join(" ");
  });
}

export function expandInvoiceLine(name) {
  let text = String(name || "").trim();
  if (!text) return text;

  text = expandCompactPack(text);
  text = text.replace(/\b(\d{1,2}(?:\.\d+)?)Z\b/gi, (_, size) => {
    const n = Number(size);
    if (n >= 6 && n <= 40) return `${size}oz`;
    return `${size}Z`;
  });
  text = text.replace(/\b(\d{3,4})\s*ML\b/gi, "$1ml");
  text = text.replace(/\b(\d(?:\.\d+)?)\s*L(?:TR|T|ITER)?\b/gi, "$1L");
  text = text.replace(/\b(\d+\.?\d*)\s*grs?\b/gi, "$1g");

  for (const [code, words] of ABBREVS) {
    text = text.replace(new RegExp(`\\b${code}\\b`, "gi"), words);
  }

  return text.replace(/\s+/g, " ").trim();
}
