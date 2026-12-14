/** Normalize website checkout body.sku / body.items / body.qty into unique [{sku,qty}] sorted by sku. */
export function normalizeCheckoutItems(body) {
  const raw = Array.isArray(body?.items) && body.items.length
    ? body.items
    : body?.sku
      ? [{ sku: body.sku, qty: body.qty }]
      : [];
  const bySku = new Map();
  for (const row of raw) {
    const sku = String(row?.sku || "").trim();
    if (!sku) continue;
    const qty = Math.max(1, Math.min(999, Math.trunc(Number(row?.qty) || 1)));
    bySku.set(sku, (bySku.get(sku) || 0) + qty);
  }
  return [...bySku.entries()]
    .map(([sku, qty]) => ({ sku, qty: Math.min(999, qty) }))
    .sort((a, b) => a.sku.localeCompare(b.sku, undefined, { sensitivity: "base" }));
}
