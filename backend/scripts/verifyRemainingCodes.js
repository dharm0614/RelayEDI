import dotenv from "dotenv";
dotenv.config();

const GO = process.env.GO_UPC_API_BASE || "https://go-upc.com/api/v1/code";
const KEY = process.env.GO_UPC_API_KEY;
const UA = "InvoiceOCR/1.0 forensic";

const codes = [
  "090478212135",
  "090478006956",
  "090478321103",
  "090478321301",
  "090478321202",
  "090478331102",
  "090478415024",
  "090478410067",
  "090478415017",
  "090478415511",
  "090478008332",
  "7622201770570",
  "7622201692803",
  "748757000378",
  "0748757000378",
  "7501011114517",
  "028400770613",
  "069000030301",
  "012000016431",
  "856905003239",
  "856905003314",
  "7500478042319",
  "7501011132191",
  "7500478016587",
  "75073244",
  "090478210445",
];

async function goUpc(code) {
  const res = await fetch(`${GO}/${code}`, { headers: { Authorization: `Bearer ${KEY}` } });
  const j = await res.json().catch(() => ({}));
  const p = j.product || {};
  const specs = Object.fromEntries((p.specs || []).map((pair) => [String(pair[0] || ""), String(pair[1] || "")]));
  return {
    code,
    http: res.status,
    name: p.name || null,
    brand: p.brand || null,
    specs,
    desc: String(p.description || "").slice(0, 140),
  };
}

async function off(code) {
  const res = await fetch(`https://world.openfoodfacts.org/api/v2/product/${code}.json`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
  });
  const j = await res.json().catch(() => ({}));
  const p = j.product || {};
  return {
    code,
    status: j.status,
    name: p.product_name || p.product_name_en || null,
    brands: p.brands || null,
    quantity: p.quantity || null,
    product_quantity: p.product_quantity || null,
    unit: p.product_quantity_unit || null,
  };
}

for (const code of codes) {
  const g = await goUpc(code);
  await new Promise((r) => setTimeout(r, 550));
  const o = await off(code);
  console.log(JSON.stringify({ go: g, off: o }));
}
