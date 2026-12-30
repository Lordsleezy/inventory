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
  needsLabel: 'Needs label',
  toShip: 'To ship',
  packaged: 'Packaged',
  shipped: 'Shipped',
  delivered: 'Delivered',
  canceled: 'Canceled',
};

/** Store-phone clerk queues. Other phones keep the longer stage names. */
export const STORE_PHONE_SEG: Record<string, string> = {
  verifyWeight: 'Weigh',
  needsLabel: 'Label',
  toShip: 'Pack',
  packaged: 'Ship',
  shipped: 'Shipped',
  delivered: 'Delivered',
  canceled: 'Canceled',
};
