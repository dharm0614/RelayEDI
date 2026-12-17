/**
 * Single Anthropic credential for Vision, OCR, gap-filler, and harvest.
 * Aliases such as ANTHROPIC_API_KEY, CLAUDE_KEY, and VISION_KEY are not read.
 */
import dotenv from "dotenv";
dotenv.config();

export const CLAUDE_API_KEY_MISSING_MESSAGE =
  "CLAUDE_API_KEY is missing or invalid. Set the Railway project Shared Variable CLAUDE_API_KEY (sk-ant-...). Aliases such as ANTHROPIC_API_KEY, CLAUDE_KEY, and VISION_KEY are not read. Do not skip Vision.";

export function getClaudeApiKey() {
  return String(process.env.CLAUDE_API_KEY || "").trim();
}

export function isUsableClaudeApiKey(key = getClaudeApiKey()) {
  const trimmed = String(key || "").trim();
  if (!trimmed.startsWith("sk-ant-")) return false;
  if (trimmed.includes("[your_key]")) return false;
  return trimmed.length > 20;
}

export function requireClaudeApiKey(context = "Relay") {
  const key = getClaudeApiKey();
  if (!isUsableClaudeApiKey(key)) {
    throw new Error(`${context}: ${CLAUDE_API_KEY_MISSING_MESSAGE}`);
  }
  return key;
}
