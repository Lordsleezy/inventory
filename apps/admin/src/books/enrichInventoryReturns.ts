import type { InventorySummary, Report, Row } from './types';

/** Inventory summary returns historically omitted refunded_at; merge it from the report row. */
export function enrichInventoryReturns(inventory: InventorySummary, report: Report): InventorySummary {
  const source = report.returns || [];
  if (!source.length || !(inventory.returns || []).length) return inventory;
  const bySkuOrder = new Map<string, Row>();
  for (const row of source) {
    const order = String(row.external_order_id || row.external_return_id || row.order_id || '');
    bySkuOrder.set(`${String(row.sku || '')}|${order}`, row);
    bySkuOrder.set(String(row.sku || ''), row);
  }
  const returns = (inventory.returns || []).map((row) => {
    const order = String(row.order_id || '');
    const match = bySkuOrder.get(`${String(row.sku || '')}|${order}`) || bySkuOrder.get(String(row.sku || ''));
    if (!match) return row;
    return {
      ...row,
      refunded_at: row.refunded_at ?? match.refunded_at ?? null,
      buyer_keeps_item: row.buyer_keeps_item ?? match.buyer_keeps_item,
      disposition: row.disposition ?? match.disposition,
      route_to: row.route_to ?? match.route_to,
      return_label_cents: row.label_cents ?? row.return_label_cents ?? match.return_label_cents,
    };
  });
  return { ...inventory, returns };
}
