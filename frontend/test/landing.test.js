import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const landing = fs.readFileSync(path.join(import.meta.dirname, "../src/pages/Landing.jsx"), "utf8");
const shell = fs.readFileSync(path.join(import.meta.dirname, "../src/components/AppShell.jsx"), "utf8");

test("header Sign in uses the same white button as Start with your first store", () => {
  const whiteCta = 'className="rounded-[6px] bg-white px-3 py-2 text-sm font-semibold text-black hover:bg-neutral-200"';
  assert.equal(shell.split(whiteCta).length - 1, 2);
  assert.match(shell, /Sign in/);
  assert.doesNotMatch(shell, /btn-ghost btn-inline text-white/);
});

test("landing FAQ has no accountant upload item and does not pitch Modisoft-only files", () => {
  assert.doesNotMatch(landing, /Can an accountant upload/);
  assert.doesNotMatch(landing, /Accountants can view invoices/);
  assert.doesNotMatch(landing, /for Modisoft/i);
  assert.match(landing, /An EDI file your POS can take, plus CSV/);
});
