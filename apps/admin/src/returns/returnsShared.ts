import { displayProductTitle } from '@floor/store';

export type Refund = {
  id: string;
  amount_cents: number;
  refunded_on: string;
  channel: string;
  kind: string;
  item_kept: boolean;
  note: string | null;
  created_at: string;
};

export type ReturnRow = {
  id: string;
  kind?: string;
  sku: string;
  title?: string;
  channel: string;
  status: string;
  reason: string;
  fault?: string | null;
  external_order_id: string | null;
  external_return_id?: string | null;
  buyer_name?: string | null;
  refund_cents: number;
  return_label_cents: number;
  label_paid_by: string;
  tracking_number?: string | null;
  carrier?: string | null;
  requested_qty?: number;
  replacement_sku?: string | null;
  replacement_id?: string | null;
  approved_at?: string | null;
  sale_id?: number | null;
  route_to?: string;
  in_person?: boolean | null;
  raw?: { in_person?: boolean; raw_state?: string } | null;
  created_at: string;
  label_sent_at?: string | null;
  in_transit_at?: string | null;
  received_at?: string | null;
  closed_at?: string | null;
  refunded_at?: string | null;
  refunds?: Refund[];
};

export function isReplacementReturn(row: Pick<ReturnRow, 'replacement_sku' | 'replacement_id' | 'external_return_id' | 'kind'>) {
  if (row.kind === 'replacement') return true;
  if (row.replacement_sku || row.replacement_id) return true;
  return String(row.external_return_id || '').startsWith('replacement:');
}

export function isBuyerKeeps(row: Pick<ReturnRow, 'route_to' | 'status'>) {
  return row.route_to === 'buyer_keeps' || row.status === 'refunded_no_return';
}

export function labeledInPerson(row: { in_person?: boolean | null; raw?: { in_person?: boolean } | null }): boolean | null {
  if (typeof row.in_person === 'boolean') return row.in_person;
  if (row.raw && typeof row.raw.in_person === 'boolean') return row.raw.in_person;
  return null;
}

export function isInStoreReturn(row: { channel?: string | null; in_person?: boolean | null; raw?: { in_person?: boolean } | null }) {
  const flag = labeledInPerson(row);
  if (flag === true) return true;
  if (flag === false) return false;
  return row.channel === 'floor';
}

export function returnListTitle(row: ReturnRow) {
  return displayProductTitle({ title: row.title, fallback: `SKU ${row.sku}` });
}

export function returnListSubtitle(row: ReturnRow, channelLabel: string, reasonLabel?: string) {
  const bits = [`SKU ${row.sku}`, channelLabel];
  if (isInStoreReturn(row)) bits.push('In person');
  if (isReplacementReturn(row)) {
    if (row.replacement_sku) bits.push(`sent ${row.replacement_sku}`);
  } else if (reasonLabel) {
    bits.push(reasonLabel);
  }
  return bits.join(' · ');
}

/** Short red note for list rows that need owner action. */
export function returnAttentionNote(row: ReturnRow): string | null {
  if (isBuyerKeeps(row)) {
    if (!(row.refund_cents > 0) && !row.refunded_at) return 'Missing refund amount';
    return null;
  }
  if (['closed', 'canceled', 'denied', 'dispositioned'].includes(row.status)) return null;
  if (isInStoreReturn(row)) return 'Choose where it goes';
  if (!String(row.tracking_number || '').trim()) return 'No tracking';
  if (!(row.refund_cents > 0) && !row.refunded_at && !isReplacementReturn(row)) return 'Missing refund amount';
  return null;
}

export const RETURN_STEPS = [
  { id: 'requested', label: 'Requested' },
  { id: 'shipped', label: 'Shipped back' },
  { id: 'received', label: 'Received' },
  { id: 'refunded', label: 'Refunded' },
] as const;

/** Index into RETURN_STEPS for the horizontal status line. */
export function returnStepIndex(row: ReturnRow): number {
  if (row.refunded_at || ['closed', 'dispositioned', 'refunded_no_return'].includes(row.status)) return 3;
  if (['received', 'inspected'].includes(row.status)) return 2;
  if (row.status === 'in_transit' || row.in_transit_at) return 1;
  return 0;
}

export type Candidate = {
  sale_id: number;
  sku: string;
  title: string;
  qty: number;
  qty_open: number;
  channel: string;
  price_cents: number;
  buyer: string | null;
  order_ref: string;
  hint_refund_cents?: number | null;
  hint_tracking?: string | null;
};

export type TrackingEvent = {
  status: string;
  status_detail?: string | null;
  location?: string | null;
  occurred_at: string;
  carrier?: string | null;
  current?: boolean;
};

export type TrackingBundle = {
  status_line: string;
  eta?: string | null;
  carrier?: string | null;
  events: TrackingEvent[];
  tracking_source?: string | null;
};

export const STATUS_LABEL: Record<string, string> = {
  requested: 'Requested',
  label_sent: 'Label sent',
  approved: 'Label sent',
  in_transit: 'Shipped back',
  received: 'Received',
  inspected: 'Received',
  dispositioned: 'Closed',
  closed: 'Closed',
  refunded_no_return: 'Kept item',
  denied: 'Closed',
  canceled: 'Closed',
};

export function statusLabel(status: string, routeTo?: string) {
  if (status === 'refunded_no_return' || routeTo === 'buyer_keeps') return 'Kept item';
  return STATUS_LABEL[status] || status.replace(/_/g, ' ');
}

export function statusTone(status: string, routeTo?: string): 'warn' | 'ok' | 'info' | 'muted' {
  const s = routeTo === 'buyer_keeps' ? 'kept' : status;
  if (s === 'requested' || s === 'label_sent' || s === 'approved') return 'warn';
  if (s === 'in_transit') return 'info';
  if (s === 'received' || s === 'inspected') return 'ok';
  if (s === 'kept' || s === 'refunded_no_return') return 'muted';
  return 'muted';
}

export function laToday() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

export function cents(raw: string) {
  const n = Math.round(Number(String(raw).replace(/[$,\s]/g, '')) * 100);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function dollars(centsVal: number) {
  return (centsVal / 100).toFixed(2);
}
