import crypto from "crypto";
import bcrypt from "bcryptjs";

export function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString("hex");
}

export function generateApiKey() {
  const raw = `ioc_live_${crypto.randomBytes(24).toString("hex")}`;
  return raw;
}

export async function hashSecret(value) {
  return bcrypt.hash(value, 12);
}

export async function verifySecret(value, hash) {
  return bcrypt.compare(value, hash);
}

export function webhookSignature(secret, payload) {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

function credentialKey() {
  return crypto.createHash("sha256").update(process.env.JWT_SECRET || "invoice-ocr-pos").digest();
}

export function encryptSecret(plain) {
  if (plain == null || plain === "") return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", credentialKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]).toString("base64");
}

export function decryptSecret(payload) {
  if (!payload) return null;
  const buf = Buffer.from(String(payload), "base64");
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const encrypted = buf.subarray(28);
  const decipher = crypto.createDecipheriv("aes-256-gcm", credentialKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}

export function maskSecret(value) {
  const text = String(value || "");
  if (text.length < 8) return text ? "••••" : "";
  return `${text.slice(0, 4)}…${text.slice(-4)}`;
}

export function slugify(name) {
  return String(name || "org")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48) || `org-${randomToken(4)}`;
}
