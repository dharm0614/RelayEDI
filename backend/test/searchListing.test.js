import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const frontend = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../frontend");
const html = fs.readFileSync(path.join(frontend, "index.html"), "utf8");

test("index.html uses RelayEDI title and product description, not GoDaddy copy", () => {
  assert.match(html, /<title>RelayEDI — Scan invoices into EDI<\/title>/);
  assert.match(html, /name="description"/);
  assert.match(html, /Photograph a convenience-store invoice/);
  assert.doesNotMatch(html, /web design services/i);
  assert.doesNotMatch(html, /digital marketing/i);
  assert.doesNotMatch(html, /godaddy/i);
});

test("search crawlers get a 144x144 PNG icon, /favicon.ico, and Organization JSON-LD", () => {
  assert.match(html, /rel="icon" href="\/favicon.ico"/);
  assert.match(html, /rel="icon" type="image\/png" sizes="144x144" href="\/favicon-144.png"/);
  assert.match(html, /favicon-96.png/);
  assert.match(html, /apple-touch-icon.png/);
  assert.match(html, /og-image.png/);
  assert.match(html, /"@type": "Organization"/);
  assert.match(html, /"name": "RelayEDI"/);
  assert.match(html, /"url": "https:\/\/www\.relayedi\.com\/"/);
  assert.match(html, /"url": "https:\/\/www\.relayedi\.com\/favicon-512\.png"/);
  assert.match(html, /"width": 512/);
  assert.match(html, /"height": 512/);
  const publicDir = path.join(frontend, "public");
  for (const file of [
    "favicon.ico",
    "favicon-48.png",
    "favicon-96.png",
    "favicon-144.png",
    "favicon-192.png",
    "favicon-512.png",
    "apple-touch-icon.png",
    "og-image.png",
    "robots.txt",
    "site.webmanifest",
    "sitemap.xml",
  ]) {
    const full = path.join(publicDir, file);
    assert.equal(fs.existsSync(full), true, `missing ${file}`);
    assert.ok(fs.statSync(full).size > 32, `${file} is empty`);
  }
  function pngSize(file) {
    const buf = fs.readFileSync(path.join(publicDir, file));
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  }
  assert.deepEqual(pngSize("favicon-144.png"), { width: 144, height: 144 });
  assert.deepEqual(pngSize("favicon-96.png"), { width: 96, height: 96 });
  assert.deepEqual(pngSize("favicon-512.png"), { width: 512, height: 512 });
});
