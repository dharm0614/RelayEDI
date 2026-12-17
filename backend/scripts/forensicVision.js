import fs from "fs/promises";
import path from "path";
import dotenv from "dotenv";
dotenv.config();

import { requireClaudeApiKey } from "../lib/claudeApiKey.js";

const KEY = requireClaudeApiKey("forensicVision");
const MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-4-6";
const dir = "/tmp/invoice23";
const files = ["page-1.jpg", "page-2.jpg", "page-3.jpg", "page-4.jpg"];
const prompt = `Extract EVERY barcode, SKU, or numeric identifier on this invoice page, including faint/damaged ones. Copy digits printed next to product lines. Do not invent codes. If a number is a price, skip it. Return JSON only:
{"page_note":"","barcodes":[{"code":"...","near_text":"..."}]}`;

const out = [];
for (const name of files) {
  const buf = await fs.readFile(path.join(dir, name));
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": KEY, "anthropic-version": "2023-06-01" },
    signal: AbortSignal.timeout(120000),
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 4096,
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: buf.toString("base64") } },
            { type: "text", text: prompt },
          ],
        },
      ],
    }),
  });
  const payload = await res.json();
  const text = (payload.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
  out.push({ file: name, http: res.status, text: text.slice(0, 4000) });
  console.log("done", name, res.status);
}
await fs.writeFile("reports/forensic-vision.json", JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
