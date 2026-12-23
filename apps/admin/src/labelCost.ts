/** Parse a typed label price into cents. Empty or out of range returns null. */
export function parseLabelCostCents(raw: string): number | null {
  const cleaned = String(raw || '').replace(/[$,\s]/g, '');
  if (!cleaned) return null;
  const dollars = Number(cleaned);
  if (!Number.isFinite(dollars)) return null;
  const cents = Math.round(dollars * 100);
  if (cents < 0 || cents > 50000) return null;
  return cents;
}

export function labelCostDraft(cents: number | null | undefined): string {
  if (cents == null || !Number.isFinite(cents)) return '';
  return (cents / 100).toFixed(2);
}
