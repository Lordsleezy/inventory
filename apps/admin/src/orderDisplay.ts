/** Listing title for UI — drops trailing " | SKU 12345" but does not change stored data. */
export function displayOrderTitle(title: string | null | undefined): string {
  const raw = (title || 'Item').trim();
  const stripped = raw.replace(/\s*\|\s*SKU\s*#?\d[\dA-Za-z-]*\s*$/i, '').trim();
  return stripped || raw || 'Item';
}

export type PackPickOrder = {
  sku?: string | null;
  line_qty?: number | null;
  pack_parent_sku?: string | null;
  pack_of?: number | null;
};

/** Pack order pull: parent SKU and how many singles to take off that bin. */
export function orderPackPick(order: PackPickOrder): { parentSku: string; packSku: string; packOf: number; pull: number } | null {
  const parentSku = String(order.pack_parent_sku || '').trim();
  const packSku = String(order.sku || '').trim();
  const packOf = Math.trunc(Number(order.pack_of));
  if (!parentSku || !packSku || packSku === 'UNMATCHED' || !Number.isInteger(packOf) || packOf < 2) return null;
  const packs = Math.max(1, Math.trunc(Number(order.line_qty) || 1));
  return { parentSku, packSku, packOf, pull: packOf * packs };
}

/** Warehouse line. Pack orders lead with the parent SKU Jacob wrote on the bin. */
export function orderSkuLine(order: PackPickOrder): string {
  const pick = orderPackPick(order);
  if (pick) return `Grab ${pick.pull} of SKU ${pick.parentSku}`;
  const sku = String(order.sku || '').trim();
  return sku ? `SKU ${sku}` : 'SKU —';
}

/** Renamed pack SKU, such as 89032-3. Empty when the order is not a pack. */
export function orderPackSkuLine(order: PackPickOrder): string {
  const pick = orderPackPick(order);
  return pick ? pick.packSku : '';
}

/** Pack size label for the compact order meta line. */
export function orderPackOfLine(order: PackPickOrder): string {
  const pick = orderPackPick(order);
  return pick ? `Pack of ${pick.packOf}` : '';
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
