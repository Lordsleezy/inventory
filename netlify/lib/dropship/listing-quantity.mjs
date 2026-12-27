// Limit the units offered on eBay so supplier stock does not exhaust the
// seller's monthly listing-value limit. Floor still stores the actual CJ stock.
export const MAX_DROPSHIP_EBAY_SKU_QTY = 5;

export function capDropshipEbayQuantity(qty) {
  const n = Math.max(0, Math.trunc(Number(qty) || 0));
  return Math.min(MAX_DROPSHIP_EBAY_SKU_QTY, n);
}
