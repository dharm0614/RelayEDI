export function isEmail(value) {
  return String(value || "").includes("@") && String(value).length >= 5;
}

export function isStrongPassword(value) {
  return String(value || "").length >= 8;
}
