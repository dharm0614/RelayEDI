import test from "node:test";
import assert from "node:assert/strict";
import {
  CLAUDE_API_KEY_MISSING_MESSAGE,
  isUsableClaudeApiKey,
  requireClaudeApiKey,
} from "../lib/claudeApiKey.js";
import { assertAppConfig } from "../lib/config.js";

test("ANTHROPIC_API_KEY and other aliases are not a usable Claude key", () => {
  const prevClaude = process.env.CLAUDE_API_KEY;
  const prevAnthropic = process.env.ANTHROPIC_API_KEY;
  const prevJwt = process.env.JWT_SECRET;
  const prevDataset = process.env.BIGQUERY_DATASET_ID;
  delete process.env.CLAUDE_API_KEY;
  process.env.ANTHROPIC_API_KEY = "not-a-claude-key";
  process.env.JWT_SECRET = "x".repeat(32);
  delete process.env.BIGQUERY_DATASET_ID;
  try {
    assert.equal(isUsableClaudeApiKey(), false);
    assert.throws(() => requireClaudeApiKey("Invoice OCR"), /CLAUDE_API_KEY is missing or invalid/);
    assert.throws(() => requireClaudeApiKey("Invoice OCR"), (err) => {
      assert.match(err.message, /ANTHROPIC_API_KEY, CLAUDE_KEY, and VISION_KEY are not read/);
      assert.match(err.message, new RegExp(CLAUDE_API_KEY_MISSING_MESSAGE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      return true;
    });
    assert.throws(() => assertAppConfig(), /Web service:.*CLAUDE_API_KEY/);
  } finally {
    if (prevClaude) process.env.CLAUDE_API_KEY = prevClaude;
    else delete process.env.CLAUDE_API_KEY;
    if (prevAnthropic) process.env.ANTHROPIC_API_KEY = prevAnthropic;
    else delete process.env.ANTHROPIC_API_KEY;
    if (prevJwt) process.env.JWT_SECRET = prevJwt;
    else delete process.env.JWT_SECRET;
    if (prevDataset == null) delete process.env.BIGQUERY_DATASET_ID;
    else process.env.BIGQUERY_DATASET_ID = prevDataset;
  }
});
