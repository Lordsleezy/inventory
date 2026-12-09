/** Listing title for UI — drops trailing " | SKU 12345" but does not change stored data. */
export function displayOrderTitle(title: string | null | undefined): string {
  const raw = (title || 'Item').trim();
  const stripped = raw.replace(/\s*\|\s*SKU\s*#?\d[\dA-Za-z-]*\s*$/i, '').trim();
  return stripped || raw || 'Item';
}

/** Packing qty from web_orders.line_qty. Hide ×1 so single-unit rows stay quiet. */
export function orderLineQtyLabel(qty: number | null | undefined): string {
  const n = Math.trunc(Number(qty));
  return Number.isInteger(n) && n > 1 ? `×${n}` : '';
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
