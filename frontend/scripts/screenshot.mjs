import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const base = process.env.VISUAL_BASE_URL || "http://127.0.0.1:5173";
const outDir = process.env.VISUAL_OUT || "/tmp/relay-screenshots";
const screens = [
  { id: "landing", path: "/" },
  { id: "login", path: "/login" },
  { id: "register", path: "/register" },
];
const widths = [1280, 1024, 768, 375];

fs.mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
const report = [];

for (const screen of screens) {
  for (const width of widths) {
    const page = await browser.newPage({ viewport: { width, height: width < 768 ? 812 : 900 } });
    const consoleErrors = [];
    page.on("pageerror", (err) => consoleErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (/stripe\/config|ECONNREFUSED|Failed to fetch|net::ERR|502 \(Bad Gateway\)/i.test(text)) return;
        consoleErrors.push(text);
      }
    });
    await page.goto(`${base}${screen.path}`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(400);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
    );
    const file = path.join(outDir, `${screen.id}-${width}.png`);
    await page.screenshot({ path: file, fullPage: true });
    report.push({ screen: screen.id, width, overflow, consoleErrors, file });
    await page.close();
  }
}

await browser.close();
fs.writeFileSync(path.join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (report.some((row) => row.overflow || row.consoleErrors.length)) process.exit(1);
