/** Coerce Floor Unit Retail from DB / JSON (int, numeric string) into integer cents. */
export function coerceRetailCents(value) {
  if (value == null || value === "") return null;
  if (Number.isInteger(value) && value >= 0) return value;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n);
}
