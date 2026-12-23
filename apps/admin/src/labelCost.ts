import type { LabelUploadUi } from './labelUploadFeedback';

export type UploadedLabelCostOrder = {
  id: string;
  channel?: string | null;
  status?: string | null;
  fulfillment?: string | null;
  label_origin?: string | null;
  label_uploaded_at?: string | null;
  label_storage_path?: string | null;
  label_cost_cents?: number | null;
  label_tracking_mismatch?: boolean | null;
  tracking_number?: string | null;
  tracking_needs_entry?: boolean | null;
  carrier?: string | null;
  shipped_at?: string | null;
  delivered_at?: string | null;
};

/** Pirate Ship and other uploaded labels need a typed price. Depop and Mercari labels are not bought here. */
export function uploadedLabelNeedsCost(order: UploadedLabelCostOrder): boolean {
  const channel = (order.channel || '').toLowerCase();
  if (channel === 'depop' || channel === 'mercari') return false;
  if (order.status && order.status !== 'paid') return false;
  if (order.fulfillment && order.fulfillment !== 'ship') return false;
  if (order.shipped_at || order.delivered_at) return false;
  if (order.label_cost_cents != null) return false;
  return order.label_origin === 'upload' || !!order.label_uploaded_at;
}

export function newestUploadedLabelMissingCost<T extends UploadedLabelCostOrder>(orders: T[]): T | null {
  const missing = orders.filter(uploadedLabelNeedsCost);
  missing.sort((a, b) => String(b.label_uploaded_at || '').localeCompare(String(a.label_uploaded_at || '')));
  return missing[0] || null;
}

/** After the price is saved, continue the same tracking step the upload would have opened. */
export function uploadedLabelFollowUp(order: UploadedLabelCostOrder): LabelUploadUi {
  if (order.label_tracking_mismatch) {
    return { kind: 'mismatch', message: "The label we read doesn't match eBay's tracking number." };
  }
  if (order.tracking_number) {
    return { kind: 'hit', number: order.tracking_number, carrier: order.carrier };
  }
  if (order.tracking_needs_entry) {
    return { kind: 'manual', message: "Couldn't read tracking from this label. Enter it on the order page." };
  }
  return { kind: 'ok' };
}

/** Parse a typed label price into cents. Empty or out of range returns null. */
export function parseLabelCostCents(raw: string): number | null {
  const cleaned = String(raw || '').replace(/[$,\s]/g, '');
  if (!cleaned) return null;
  const dollars = Number(cleaned);
  if (!Number.isFinite(dollars)) return null;
  const cents = Math.round(dollars * 100);
  if (cents < 0 || cents > 50000) return null;
  return cents;
}

export function labelCostDraft(cents: number | null | undefined): string {
  if (cents == null || !Number.isFinite(cents)) return '';
  return (cents / 100).toFixed(2);
}
