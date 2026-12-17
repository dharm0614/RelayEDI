import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const css = fs.readFileSync(path.join(import.meta.dirname, "../src/index.css"), "utf8");

test("css tokens include the required palette and type scale", () => {
  for (const token of ["#0a0a0a", "#171717", "#262626", "#404040", "#737373", "#a3a3a3", "#e5e5e5", "#f5f5f5"]) {
    assert.match(css, new RegExp(token, "i"));
  }
  assert.match(css, /--radius-card:\s*8px/);
  assert.match(css, /--radius-control:\s*6px/);
  assert.match(css, /--duration-fast:\s*160ms/);
  assert.match(css, /\.btn-primary/);
  assert.match(css, /\.btn-secondary/);
  assert.match(css, /\.btn-ghost/);
  assert.match(css, /\.btn-destructive/);
  assert.match(css, /\.badge-success/);
  assert.match(css, /\.progress-steps/);
  assert.match(css, /\.skeleton/);
});

test("visual gallery fixture lists main screens", () => {
  const gallery = fs.readFileSync(path.join(import.meta.dirname, "visual-screens.json"), "utf8");
  const screens = JSON.parse(gallery);
  assert.deepEqual(
    screens.map((s) => s.id),
    ["landing", "login", "register", "invoices", "invoice-detail", "billing", "stores"]
  );
});
