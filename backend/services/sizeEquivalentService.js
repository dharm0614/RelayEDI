import { getClaudeApiKey, isUsableClaudeApiKey } from "../lib/claudeApiKey.js";
import { cacheGet, cacheSet } from "./cacheService.js";
import { normalizeSizeValue, sizeToMl } from "./sizeExtractorService.js";

const CLAUDE_MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-4-6";
const CACHE_PREFIX = "invoice_ocr:size_eq:";
const CACHE_TTL_SECONDS = 60 * 60 * 24 * 90;
const VOLUME_TOLERANCE = 0.05;

const memoryPairs = new Map();

function canonSize(value) {
  return String(normalizeSizeValue(value) || value || "")
    .toLowerCase()
    .replace(/\s+/g, "");
}

function pairKey(left, right) {
  const a = canonSize(left);
  const b = canonSize(right);
  return [a, b].sort().join("|");
}

function seedKnownEquivalents() {
  const yes = [
    ["500ml", "16.9oz"],
    ["500ml", "16.09oz"],
    ["16.9oz", "16.09oz"],
    ["12oz", "355ml"],
    ["12.5oz", "370ml"],
    ["1.5L", "50.7oz"],
    ["1.5L", "1500ml"],
  ];
  for (const [a, b] of yes) memoryPairs.set(pairKey(a, b), true);
  memoryPairs.set(pairKey("1L", "20oz"), false);
}

seedKnownEquivalents();

export function volumeWithinTolerance(invoiceSize, dbSize, tolerance = VOLUME_TOLERANCE) {
  const a = sizeToMl(invoiceSize);
  const b = sizeToMl(dbSize);
  if (a == null || b == null) return null;
  const rel = Math.abs(a - b) / Math.max(a, b);
  return rel <= tolerance;
}

export function sizeEquivalentNote(dbSize) {
  const size = normalizeSizeValue(dbSize) || dbSize || "catalog";
  return `Matched ${size} variant (size equivalent)`;
}

async function readCache(key) {
  if (memoryPairs.has(key)) return memoryPairs.get(key);
  const stored = await cacheGet(`${CACHE_PREFIX}${key}`).catch(() => null);
  if (stored === true || stored === false) {
    memoryPairs.set(key, stored);
    return stored;
  }
  if (stored === "yes" || stored === "YES") {
    memoryPairs.set(key, true);
    return true;
  }
  if (stored === "no" || stored === "NO") {
    memoryPairs.set(key, false);
    return false;
  }
  return null;
}

async function writeCache(key, yes) {
  memoryPairs.set(key, yes);
  await cacheSet(`${CACHE_PREFIX}${key}`, yes, CACHE_TTL_SECONDS).catch(() => {});
}

function parseYesNo(text) {
  const raw = String(text || "").trim();
  if (/^yes\b/i.test(raw)) return true;
  if (/^no\b/i.test(raw)) return false;
  return null;
}

async function askClaudeEquivalent(invoiceSize, dbSize) {
  const apiKey = getClaudeApiKey();
  if (!isUsableClaudeApiKey(apiKey) || process.env.SIZE_EQUIV_SKIP_MODEL === "1") return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: CLAUDE_MODEL,
        max_tokens: 20,
        messages: [
          {
            role: "user",
            content:
              `Is ${invoiceSize} equivalent to ${dbSize}? Answer only YES or NO.\n` +
              `Examples: "Is 500ml equivalent to 16.9oz?" → YES\n` +
              `"Is 1L equivalent to 500ml?" → NO`,
          },
        ],
      }),
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const payload = await response.json();
    const text = (payload.content || [])
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");
    return parseYesNo(text);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * True when the invoice size can use the catalog size's GTIN.
 * Out-of-tolerance volumes (1L vs 20oz) never match. In-tolerance pairs
 * (500ml vs 16.9oz) are cached so the model is not asked twice.
 */
export async function matchSizeEquivalent(invoiceSize, dbSize, { askModel } = {}) {
  if (!invoiceSize || !dbSize) return false;
  const left = canonSize(invoiceSize);
  const right = canonSize(dbSize);
  if (!left || !right) return false;
  if (left === right) return true;

  const within = volumeWithinTolerance(invoiceSize, dbSize);
  if (within === false) return false;

  const key = pairKey(invoiceSize, dbSize);
  const cached = await readCache(key);
  if (cached != null) return cached && within !== false;

  const ask = askModel || askClaudeEquivalent;
  const modelYes = await ask(invoiceSize, dbSize);
  const yes = modelYes == null ? within === true : modelYes === true;
  const ok = Boolean(yes && within !== false);
  await writeCache(key, ok);
  return ok;
}

export function resetSizeEquivalentCacheForTests() {
  memoryPairs.clear();
  seedKnownEquivalents();
}

export { VOLUME_TOLERANCE, pairKey as sizeEquivalentPairKey };
