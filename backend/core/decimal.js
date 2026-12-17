/**
 * Exact fixed-point arithmetic for invoice money and quantities.
 *
 * Totals have to reconcile to the cent against a vendor file, so nothing here
 * may touch a float. Values are BigInt micros (six decimal places), which is
 * enough for a per-unit cost like 1.200 and for 1/3-of-a-case quantities.
 */

export const SCALE = 6n;
const FACTOR = 10n ** SCALE;

export function dec(value) {
  if (typeof value === "bigint") return value;
  if (value == null || value === "") return 0n;
  const text = String(value).trim();
  if (!/^-?\d*(\.\d*)?$/.test(text)) {
    throw new TypeError(`not a decimal: ${JSON.stringify(value)}`);
  }
  const negative = text.startsWith("-");
  const [whole, frac = ""] = text.replace(/^-/, "").split(".");
  const padded = (frac + "000000").slice(0, Number(SCALE));
  const micros = BigInt(whole || "0") * FACTOR + BigInt(padded || "0");
  return negative ? -micros : micros;
}

/** Read a fixed-width numeric field with implied decimals: "001059", 2 -> 10.59 */
export function fromImplied(digits, impliedDecimals) {
  const text = String(digits ?? "").trim();
  const negative = text.startsWith("-");
  const body = text.replace(/^-/, "").replace(/\D/g, "") || "0";
  const micros = BigInt(body) * FACTOR / 10n ** BigInt(impliedDecimals);
  return negative ? -micros : micros;
}

/** Inverse of fromImplied, zero padded to width. Throws rather than truncating. */
export function toImplied(value, impliedDecimals, width) {
  const scaled = value * 10n ** BigInt(impliedDecimals) / FACTOR;
  const negative = scaled < 0n;
  const body = (negative ? -scaled : scaled).toString();
  if (body.length > width - (negative ? 1 : 0)) {
    throw new RangeError(`value ${format(value)} does not fit in ${width} digits`);
  }
  return (negative ? "-" : "") + body.padStart(width - (negative ? 1 : 0), "0");
}

export const add = (a, b) => a + b;
export const sub = (a, b) => a - b;
export const mul = (a, b) => (a * b) / FACTOR;
export const abs = (a) => (a < 0n ? -a : a);
export const isZero = (a) => a === 0n;

export function format(value, decimals = 2) {
  const negative = value < 0n;
  const micros = negative ? -value : value;
  const whole = micros / FACTOR;
  const frac = (micros % FACTOR).toString().padStart(Number(SCALE), "0").slice(0, decimals);
  const text = decimals ? `${whole}.${frac}` : String(whole);
  return negative ? `-${text}` : text;
}

export function toNumber(value) {
  return Number(format(value, 6));
}
