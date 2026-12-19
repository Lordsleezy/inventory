/** Who to show on an order card. eBay Seller Hub identifies the buyer by username. */

export type OrderBuyerFields = {
  channel?: string | null;
  buyer_name?: string | null;
  buyer_username?: string | null;
};

export function orderBuyerLabel(order: OrderBuyerFields): string {
  const username = String(order.buyer_username || '').trim();
  const name = String(order.buyer_name || '').trim();
  if (String(order.channel || '').toLowerCase() === 'ebay') return username || name;
  return name;
}

export function orderBuyerMissingLabel(order: OrderBuyerFields): string {
  return String(order.channel || '').toLowerCase() === 'ebay' ? 'No buyer username' : 'No buyer name';
}
