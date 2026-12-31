import type { SupabaseClient } from '@supabase/supabase-js';
import { clerkLabelShipment } from './clerkLabel.ts';
import { dayPart, firstName } from './homeGreeting.ts';
import { listShipments, dedupeOrders } from './orderShipments.ts';
import { shipmentQueue, type StageOrder } from './orderStage.ts';
import { loadPortalWebOrders } from './webOrders.ts';
export type TraciTicketKind = 'other' | 'cant_scan' | 'technical' | 'order_issue';

export type TraciQueue = 'verifyWeight' | 'needsLabel' | 'toShip' | 'packaged';

export type TraciOrderCounts = {
  verifyWeight: number;
  needsLabel: number;
  toShip: number;
  packaged: number;
};

export type TraciOrderRow = StageOrder & {
  id?: string | null;
  payment_env?: string | null;
  order_no?: string | null;
};

export type TraciBundleState = {
  links?: { order_id: string; peer_id: string }[];
  splits?: string[];
  rates?: unknown[];
};

/** Kinds on Traci's new-ticket screen. General files as the existing `other` kind. */
export const TRACI_TICKET_KINDS: { id: TraciTicketKind; label: string; hint: string }[] = [
  { id: 'other', label: 'General', hint: 'Anything that is not an order problem.' },
  { id: 'cant_scan', label: "Can't scan", hint: 'Trouble inventorying an item, or a barcode that won’t scan' },
  { id: 'technical', label: 'Technical', hint: 'The app has a glitch or shows an error' },
  { id: 'order_issue', label: 'Order issue', hint: 'Problem with an order' },
];

export function traciHello(displayName: string | null | undefined, email: string | null | undefined, now = new Date()): string {
  const hour = Number(new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    hourCycle: 'h23',
    timeZone: 'America/Los_Angeles',
  }).format(now));
  const part = dayPart(hour);
  const hello = part === 'morning' ? 'Good morning' : part === 'afternoon' ? 'Good afternoon' : 'Good evening';
  return `${hello}, ${firstName(displayName, email)}`;
}

export function traciDateLine(now = new Date()): string {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
  const parts = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  return `${parts.weekday}, ${parts.month} ${parts.day}`;
}

function openOrders(rows: TraciOrderRow[]): TraciOrderRow[] {
  const live = rows.filter((o) => o.payment_env !== 'sandbox' && !(o.order_no || '').toLowerCase().startsWith('sandbox'));
  return dedupeOrders(live) as TraciOrderRow[];
}

/** Same shipment cards the Orders tabs count for this login. */
export function traciOrderCounts(rows: TraciOrderRow[], bundles: TraciBundleState = {}): TraciOrderCounts {
  const list = openOrders(rows);
  const ships = listShipments(list, {
    links: bundles.links || [],
    splitIds: bundles.splits || [],
    rates: bundles.rates || [],
  }) as { items: TraciOrderRow[] }[];
  const counts: TraciOrderCounts = { verifyWeight: 0, needsLabel: 0, toShip: 0, packaged: 0 };
  for (const ship of ships) {
    const key = shipmentQueue(ship.items);
    if (key === 'verifyWeight' || key === 'toShip' || key === 'packaged') counts[key] += 1;
    if (key === 'needsLabel' && clerkLabelShipment(ship.items)) counts.needsLabel += 1;
  }
  return counts;
}

export async function loadTraciOrderCounts(client: SupabaseClient): Promise<TraciOrderCounts> {
  const bundleJob = Promise.resolve(client.rpc('portal_bundle_state'));
  const { data, error } = await loadPortalWebOrders(client);
  if (error) throw new Error(error.message);
  const bundleRes = await bundleJob;
  if (bundleRes.error) throw bundleRes.error;
  const state = (bundleRes.data || {}) as TraciBundleState;
  const rows = Array.isArray(data) ? (data as TraciOrderRow[]) : [];
  return traciOrderCounts(rows, {
    links: Array.isArray(state.links) ? state.links : [],
    splits: Array.isArray(state.splits) ? state.splits.map(String) : [],
    rates: Array.isArray(state.rates) ? state.rates : [],
  });
}

export function traciTicketError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  if (raw.includes('desk_ticket_body_required')) return 'Add a short note.';
  if (raw.includes('desk_ticket_body_too_long')) return 'Note is too long (2000 characters max).';
  if (raw.includes('desk_ticket_bad_kind')) return 'Pick a ticket type.';
  if (raw.includes('portal_access_denied')) return 'You do not have access to tickets.';
  return raw || 'Could not submit the ticket.';
}

export async function createTraciTicket(
  client: SupabaseClient,
  input: { kind: TraciTicketKind; body: string; sku: string },
): Promise<void> {
  const { error } = await client.rpc('portal_desk_ticket_create', {
    p_kind: input.kind,
    p_body: input.body,
    p_sku: input.sku.trim() || null,
    p_upc: null,
  });
  if (error) throw error;
}
