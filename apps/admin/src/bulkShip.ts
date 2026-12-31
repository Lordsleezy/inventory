import type { SupabaseClient } from '@supabase/supabase-js';

type BulkShipOrder = { id: string; sku?: string | null; refund_requested_at?: string | null };
export type BulkShipRow = { id: string; items: BulkShipOrder[] };

/** A refund in progress blocks shipping, same as the single-order button. */
export function bulkShippable(row: BulkShipRow) {
  return row.items.length > 0 && row.items.every((o) => !o.refund_requested_at);
}

export function bulkShipSelected<T extends BulkShipRow>(rows: T[], ids: string[]): T[] {
  const picked = new Set(ids);
  return rows.filter((row) => bulkShippable(row) && row.items.every((o) => picked.has(o.id)));
}

export function toggleBulkShip(ids: string[], row: BulkShipRow): string[] {
  const mine = row.items.map((o) => o.id);
  return mine.every((id) => ids.includes(id)) ? ids.filter((id) => !mine.includes(id)) : [...new Set([...ids, ...mine])];
}

export function bulkShipIds(rows: BulkShipRow[]) {
  return rows.filter(bulkShippable).flatMap((row) => row.items.map((o) => o.id));
}

function reason(message: string) {
  if (message === 'order_not_shippable') return 'it can no longer ship';
  if (message === 'order_not_packaged') return 'it is not packaged';
  if (message === 'order_already_delivered') return 'it was already delivered';
  if (message === 'order_not_found') return 'it was not found';
  return message || 'unknown error';
}

/** Ships exactly the selected rows. A failure leaves that row selected. */
export async function markRowsShipped(client: SupabaseClient, rows: BulkShipRow[]) {
  let shipped = 0;
  const failedIds: string[] = [];
  const problems: string[] = [];
  for (const row of rows) {
    let ok = !!1;
    for (const o of row.items) {
      const { error } = await client.rpc('portal_mark_order_shipped', { p_order: o.id });
      if (error) {
        ok = !!0;
        failedIds.push(o.id);
        problems.push(`SKU ${o.sku || o.id}: ${reason(error.message)}`);
      }
    }
    if (ok) shipped += 1;
  }
  return {
    note: shipped ? `Marked ${shipped} order${shipped === 1 ? '' : 's'} shipped` : '',
    error: problems.length ? `Could not mark shipped. ${problems.join('. ')}` : '',
    failedIds,
  };
}
