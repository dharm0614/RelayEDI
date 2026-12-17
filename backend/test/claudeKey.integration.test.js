import test from "node:test";
import assert from "node:assert/strict";
import { requireClaudeApiKey } from "../lib/claudeApiKey.js";

test("integration tests fail loudly without CLAUDE_API_KEY", () => {
  const key = requireClaudeApiKey("Integration tests");
  assert.match(key, /^sk-ant-/);
  assert.ok(key.length > 20);
});
