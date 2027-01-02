import type { SupabaseClient } from '@supabase/supabase-js';
import { displayOrderTitle } from './orderDisplay.ts';
import { listShipments } from './orderShipments.ts';
import { orderStage, shipmentQueue, type StageOrder } from './orderStage.ts';

/** Clock login 2222's Label tab: buyer, item, SKU, and a Next button. */

export type ClerkLabelOrder = StageOrder & {
  id?: string | null;
  buyer_name?: string | null;
  buyer_username?: string | null;
  marketplace_title?: string | null;
  line_qty?: number | null;
  pack_parent_sku?: string | null;
  pack_of?: number | null;
  canceled_at?: string | null;
  refund_requested_at?: string | null;
};

export type ClerkLabelShipment<T extends ClerkLabelOrder> = { id: string; items: T[]; lead: T };

/** Mirrors order_clerk_label_eligible. Depop orders stay with admins. */
export function clerkLabelEligible(o: ClerkLabelOrder) {
  return (o.channel || '').toLowerCase() === 'ebay'
    && orderStage(o) === 'needsLabel'
    && !o.canceled_at && !o.refund_requested_at && !o.label_tracking_mismatch;
}

/** The whole box is weighed and every line still waiting on a label is hers. */
export function clerkLabelShipment(items: ClerkLabelOrder[]) {
  if (shipmentQueue(items) !== 'needsLabel') return !!0;
  return items.every((o) => orderStage(o) !== 'needsLabel' || clerkLabelEligible(o));
}

export function clerkLabelShipments<T extends ClerkLabelOrder>(
  orders: T[],
  opts: { links?: { order_id: string; peer_id: string }[]; splitIds?: string[] } = {},
): ClerkLabelShipment<T>[] {
  const open = orders.filter((o) => ['verifyWeight', 'needsLabel', 'toShip'].includes(orderStage(o)));
  return (listShipments(open, opts) as ClerkLabelShipment<T>[]).filter((ship) => clerkLabelShipment(ship.items));
}

/** The name on the shipping label. */
export function clerkLabelBuyer(items: ClerkLabelOrder[]) {
  for (const o of items) {
    const name = String(o.buyer_name || '').trim();
    if (name) return name;
  }
  for (const o of items) {
    const username = String(o.buyer_username || '').trim();
    if (username) return username;
  }
  return 'No buyer name';
}

export function clerkLabelItem(o: ClerkLabelOrder) {
  return displayOrderTitle(o.title || o.marketplace_title);
}

export function clerkLabelSku(o: ClerkLabelOrder) {
  const sku = String(o.sku || '').trim();
  if (!sku || sku === 'UNMATCHED') return '';
  const parent = String(o.pack_parent_sku || '').trim();
  const packOf = Math.trunc(Number(o.pack_of));
  if (parent && Number.isInteger(packOf) && packOf >= 2) {
    const packs = Math.max(1, Math.trunc(Number(o.line_qty) || 1));
    return `Grab ${packOf * packs} of SKU ${parent}`;
  }
  return `SKU ${sku}`;
}

export function clerkLabelIds(items: ClerkLabelOrder[]) {
  return items.filter(clerkLabelEligible).map((o) => String(o.id));
}

export function clerkLabelError(message: string) {
  if (/order_not_ready_for_label|order_not_found/.test(message)) return 'That order changed and is no longer waiting on a label.';
  if (/portal_access_denied/.test(message)) return 'This login cannot move orders out of Label.';
  return message || 'Could not move that order to Pack.';
}

/** Moves the order or bundle to Pack. Returns the time it moved. */
export async function markClerkLabelDone(client: SupabaseClient, ids: string[]): Promise<string> {
  const { data, error } = await client.rpc('portal_clerk_label_done', { p_ids: ids });
  if (error) throw new Error(clerkLabelError(error.message));
  return (data as { clerk_label_done_at?: string } | null)?.clerk_label_done_at || new Date().toISOString();
}
