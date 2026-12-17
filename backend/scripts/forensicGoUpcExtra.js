import dotenv from "dotenv";
dotenv.config();
const GO = process.env.GO_UPC_API_BASE || "https://go-upc.com/api/v1/code";
const KEY = process.env.GO_UPC_API_KEY;
const codes = [
  "750894610259",
  "7501073831551",
  "7501073842670",
  "7501073839854",
  "7501073831902",
  "090478415017",
  "090478415031",
  "090478410012",
  "090478321202",
  "896650001500",
  "896650001463",
  "8966500001647",
  "0896650001647",
];
for (const code of codes) {
  const res = await fetch(`${GO}/${code}`, { headers: { Authorization: `Bearer ${KEY}` } });
  const j = await res.json().catch(() => ({}));
  const p = j.product || {};
  console.log(JSON.stringify({ code, http: res.status, name: p.name, brand: p.brand, specs: p.specs, desc: String(p.description||"").slice(0,120) }));
  await new Promise((r) => setTimeout(r, 550));
}
