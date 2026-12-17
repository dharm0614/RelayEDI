import { AppError } from "./errors.js";

export function requireFields(body, fields) {
  for (const field of fields) {
    if (body?.[field] == null || String(body[field]).trim() === "") {
      throw new AppError(`${field} is required.`);
    }
  }
}

export function asEmail(value) {
  const email = String(value || "").trim().toLowerCase();
  if (!email.includes("@") || email.length < 5) {
    throw new AppError("A valid email is required.");
  }
  return email;
}

export function asInt(value, label = "id") {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new AppError(`Invalid ${label}.`);
  return n;
}

export const TIERS = {
  starter: { stores: 5, invoices: 100 },
  growth: { stores: 25, invoices: 500 },
  enterprise: { stores: Infinity, invoices: Infinity },
};

export const ROLES = ["owner", "admin", "user"];
