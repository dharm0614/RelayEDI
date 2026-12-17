import test from "node:test";
import assert from "node:assert/strict";
import { colors, radius, space, type } from "../src/theme/tokens.js";
import { invoiceBadge, jobStage, stageIndex } from "../src/lib/invoiceStatus.js";

test("palette is black/white/gray with status accents only", () => {
  assert.equal(colors.ink, "#0A0A0A");
  assert.equal(colors.bg, "#FFFFFF");
  assert.equal(colors.gray[800], "#262626");
  assert.equal(colors.success, "#15803d");
  assert.equal(colors.danger, "#b91c1c");
  assert.equal(colors.pending, "#b45309");
});

test("spacing and radius match the design system", () => {
  assert.deepEqual(Object.values(space), [4, 8, 12, 16, 24, 32, 48]);
  assert.equal(radius.card, 8);
  assert.equal(radius.control, 6);
  assert.equal(type.page.size, 30);
  assert.equal(type.body.size, 15);
});

test("invoice badges map processing / ready / exported / failed", () => {
  assert.deepEqual(invoiceBadge({ processing_status: "processing" }), { label: "Processing", tone: "pending" });
  assert.deepEqual(invoiceBadge({ processing_status: "ready" }), { label: "Ready", tone: "success" });
  assert.deepEqual(invoiceBadge({ processing_status: "ready", csv_exported: true }), { label: "Exported", tone: "success" });
  assert.deepEqual(invoiceBadge({ processing_status: "failed" }), { label: "Failed", tone: "error" });
});

test("upload job stages follow uploaded → OCR → UPC → EDI", () => {
  assert.equal(jobStage({ status: "uploading" }), "uploaded");
  assert.equal(jobStage({ status: "processing" }), "ocr");
  assert.equal(jobStage({ status: "processing", stage: "upc" }), "upc");
  assert.equal(jobStage({ status: "ready" }), "edi");
  assert.equal(stageIndex("edi"), 3);
});
