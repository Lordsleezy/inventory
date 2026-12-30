/** Listing title for UI — drops trailing " | SKU 12345" but does not change stored data. */
export function displayOrderTitle(title: string | null | undefined): string {
  const raw = (title || 'Item').trim();
  const stripped = raw.replace(/\s*\|\s*SKU\s*#?\d[\dA-Za-z-]*\s*$/i, '').trim();
  return stripped || raw || 'Item';
}

/** Multi-unit packing qty from web_orders.line_qty, or null when 1 / missing. */
export function orderLineQty(qty: number | null | undefined): number | null {
  const n = Math.trunc(Number(qty));
  return Number.isInteger(n) && n > 1 ? n : null;
}

/** Compact ×N text for titles/tests. Prefer OrderQtyBadge in packing UI. */
export function orderLineQtyLabel(qty: number | null | undefined): string {
  const n = orderLineQty(qty);
  return n == null ? '' : `×${n}`;
}

/** Explicit packing callout: "Ship 2", "Pack 3". Empty for single-unit rows. */
export function orderLineQtyCallout(
  qty: number | null | undefined,
  verb: 'Ship' | 'Pack' | 'Pick' = 'Ship',
): string {
  const n = orderLineQty(qty);
  return n == null ? '' : `${verb} ${n}`;
}

export const SEG_SHORT: Record<string, string> = {
  verifyWeight: 'Verify weight',
  needsReview: 'Needs review',
  needsLabel: 'Needs label',
  toShip: 'To ship',
  packaged: 'Packaged',
  shipped: 'Shipped',
  delivered: 'Delivered',
  canceled: 'Canceled',
};

/** Sold grade shown on phone order queues in place of the sales channel. */
export function orderSoldConditionLabel(condition: string | null | undefined): string {
  const text = String(condition || '').trim();
  return text || 'No grade';
}

/** Unique sold grades for a bundled shipment, in item order. */
export function shipmentSoldConditionLabel(
  items: Array<{ condition?: string | null }>,
): string {
  const seen = new Set<string>();
  const labels: string[] = [];
  for (const item of items) {
    const label = orderSoldConditionLabel(item.condition);
    if (seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels.join(' · ') || 'No grade';
}

/** Phone retail queues. Desktop keeps the longer stage names. */
export const STORE_PHONE_SEG: Record<string, string> = {
  verifyWeight: 'Weigh',
  needsReview: 'Needs review',
  needsLabel: 'Label',
  toShip: 'Pack',
  packaged: 'Ship',
  shipped: 'Shipped',
  delivered: 'Delivered',
  canceled: 'Canceled',
};
