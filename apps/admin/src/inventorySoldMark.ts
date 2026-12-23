/** Units that are gone from sellable stock. The In stock list stays on-hand only; these still show when searched or opened. */
export function inventoryUnitSold(unit: {
  state?: string | null;
  qty_on_hand?: number | null;
  sold_qty?: number | null;
  is_stocked?: boolean | null;
}): boolean {
  const state = String(unit.state || '').trim().toLowerCase();
  if (state === 'sold') return true;
  const qty = unit.qty_on_hand;
  if (qty != null && Number(qty) <= 0 && (unit.is_stocked || Number(unit.sold_qty) > 0 || state === 'available')) return true;
  return false;
}

export function inventorySoldLabel(unit: {
  state?: string | null;
  qty_on_hand?: number | null;
  sold_qty?: number | null;
  is_stocked?: boolean | null;
}): 'SOLD' | null {
  return inventoryUnitSold(unit) ? 'SOLD' : null;
}
