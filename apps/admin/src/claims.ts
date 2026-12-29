/** USPS claim packet helpers. Dates are YYYY-MM-DD in America/Los_Angeles. */

export type ClaimType = 'lost' | 'damaged';
export type ClaimStatus = 'needs_info' | 'waiting' | 'ready' | 'filed' | 'paid' | 'denied';

export type ClaimOrder = {
  id: string;
  order_no: string | null;
  sku: string;
  channel: string | null;
  buyer_name: string | null;
  marketplace_title: string | null;
  item_cents: number | null;
  label_cost_cents: number | null;
  tracking_number: string | null;
  marketplace_tracking_number: string | null;
  label_file_name: string | null;
  label_storage_path: string | null;
  label_uploaded_at: string | null;
  shipped_at: string | null;
  packaged_at: string | null;
  paid_at: string | null;
  ship_line1: string | null;
  ship_city: string | null;
  ship_region: string | null;
  ship_postal: string | null;
  carrier: string | null;
  service?: string | null;
  title?: string | null;
};

/** Match an order from the orders list. Direct web_orders reads are blocked for the signed-in app. */
export function claimOrderMatches(order: ClaimOrder, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  const hay = [
    order.order_no,
    order.sku,
    order.tracking_number,
    order.marketplace_tracking_number,
    order.label_file_name,
    order.marketplace_title,
    order.title,
    order.buyer_name,
  ];
  return hay.some((value) => String(value || '').toLowerCase().includes(q));
}

export function claimOrdersFromPortal(data: unknown): ClaimOrder[] {
  const rows = Array.isArray(data) ? data : [];
  return rows.filter((row): row is ClaimOrder => !!row && typeof row === 'object' && typeof (row as ClaimOrder).id === 'string');
}

const USPS_COVERED_CENTS = 10000;

export function digitsTracking(raw: string | null | undefined): string | null {
  const text = String(raw || '');
  const runs = text.match(/\d{13,34}/g) || [];
  if (runs.length) return runs.sort((a, b) => b.length - a.length)[0] || null;
  const digits = text.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 34) return null;
  return digits;
}

export function trackingFromOrder(order: ClaimOrder): string | null {
  return digitsTracking(order.tracking_number)
    || digitsTracking(order.marketplace_tracking_number)
    || digitsTracking(order.label_file_name);
}

export function laDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
}

export function mailedOn(order: ClaimOrder): string | null {
  return laDay(order.shipped_at) || laDay(order.label_uploaded_at) || laDay(order.packaged_at) || laDay(order.paid_at);
}

export function addDays(day: string, amount: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + amount);
  return date.toISOString().slice(0, 10);
}

export function serviceFromOrder(order: ClaimOrder): string {
  const text = `${order.service || ''} ${order.carrier || ''} ${order.label_file_name || ''}`.toLowerCase();
  if (text.includes('priority mail express') || text.includes('express')) return 'Priority Mail Express';
  if (text.includes('priority')) return 'Priority Mail';
  return 'USPS Ground Advantage';
}

export function claimWindow(type: ClaimType, service: string, mailed: string | null, today: string): {
  opensOn: string | null;
  closesOn: string | null;
  state: 'unknown' | 'waiting' | 'open' | 'closed';
} {
  if (!mailed) return { opensOn: null, closesOn: null, state: 'unknown' };
  const wait = type === 'damaged' ? 0 : service === 'Priority Mail Express' ? 7 : 15;
  const opensOn = addDays(mailed, wait);
  const closesOn = addDays(mailed, 60);
  if (today < opensOn) return { opensOn, closesOn, state: 'waiting' };
  if (today > closesOn) return { opensOn, closesOn, state: 'closed' };
  return { opensOn, closesOn, state: 'open' };
}

export function claimAmountCents(saleCents: number | null, postageCents: number | null, type: ClaimType): number | null {
  if (saleCents == null || saleCents < 0) return null;
  const covered = Math.min(saleCents, USPS_COVERED_CENTS);
  if (type === 'lost') return covered + Math.max(0, postageCents || 0);
  return covered;
}

export function missingClaimFields(input: {
  tracking: string | null;
  mailedOn: string | null;
  saleCents: number | null;
  labelPath: string | null;
  receiptPath: string | null;
}): string[] {
  const missing: string[] = [];
  if (!input.tracking) missing.push('Tracking number');
  if (!input.mailedOn) missing.push('Ship date');
  if (input.saleCents == null) missing.push('Proof of value');
  if (!input.labelPath && !input.receiptPath) missing.push('Label or drop-off receipt');
  return missing;
}

export function packetStatus(input: {
  missing: string[];
  windowState: 'unknown' | 'waiting' | 'open' | 'closed';
  current: ClaimStatus;
}): ClaimStatus {
  if (input.current === 'filed' || input.current === 'paid' || input.current === 'denied') return input.current;
  if (input.missing.length || input.windowState === 'unknown' || input.windowState === 'closed') return 'needs_info';
  if (input.windowState === 'waiting') return 'waiting';
  return 'ready';
}

export function statusLabel(status: ClaimStatus): string {
  if (status === 'needs_info') return 'Incomplete draft';
  if (status === 'waiting') return 'Waiting to file';
  if (status === 'ready') return 'Ready to file';
  if (status === 'filed') return 'Filed';
  if (status === 'paid') return 'Paid';
  return 'Denied';
}
