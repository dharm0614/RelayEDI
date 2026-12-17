export function currency(value) {
  return `$${Number(value || 0).toFixed(2)}`;
}

export function percent(value, alreadyPercent = false) {
  const n = Number(value || 0);
  return `${Math.round(alreadyPercent ? n : n * 100)}%`;
}

export function shortDate(value) {
  if (!value) return "—";
  return new Date(value).toLocaleDateString();
}
