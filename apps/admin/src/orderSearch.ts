/** Client-side order list search (SKU, buyer, order #, tracking, title). */

export type OrderSearchFields = {
  sku?: string | null;
  title?: string | null;
  order_no?: string | null;
  buyer_name?: string | null;
  buyer_username?: string | null;
  buyer_email?: string | null;
  tracking_number?: string | null;
  marketplace_tracking_number?: string | null;
  carrier?: string | null;
  channel?: string | null;
};

export function orderSearchHaystack(o: OrderSearchFields): string {
  return [
    o.sku,
    o.title,
    o.order_no,
    o.buyer_name,
    o.buyer_username,
    o.buyer_email,
    o.tracking_number,
    o.marketplace_tracking_number,
    o.carrier,
    o.channel,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
}

/** Every whitespace token must appear somewhere in the order fields. */
export function orderMatchesQuery(o: OrderSearchFields, query: string): boolean {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  const tokens = q.split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const hay = orderSearchHaystack(o);
  return tokens.every((token) => hay.includes(token));
}

export function shipmentMatchesQuery<T extends { items: OrderSearchFields[] }>(
  shipment: T,
  query: string,
): boolean {
  const q = String(query || '').trim();
  if (!q) return true;
  return (shipment.items || []).some((item) => orderMatchesQuery(item, q));
}

/** Tabs where finding an old order (disputes / pack photos) needs search. */
export function orderSegShowsSearch(seg: string): boolean {
  return seg === 'packaged' || seg === 'shipped' || seg === 'delivered' || seg === 'canceled';
}
