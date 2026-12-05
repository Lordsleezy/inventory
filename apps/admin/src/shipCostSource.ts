/** Parse ship_cost_source from sale_ledger / channel_orders.
 * Fee sync encodes void-in-flight credits as `ebay|pending:11021`. */
export function parseShipCostSource(source: string | null | undefined): {
  base: string;
  pendingCreditCents: number;
} {
  const raw = String(source || '').trim();
  if (!raw || raw === 'none') return { base: raw || 'none', pendingCreditCents: 0 };
  const m = raw.match(/\|pending:(\d+)\b/i);
  const pendingCreditCents = m ? Math.max(0, Number(m[1]) || 0) : 0;
  const base = raw.replace(/\|pending:\d+\b/gi, '').replace(/\|+/g, '|').replace(/^\||\|$/g, '') || 'ebay';
  return { base, pendingCreditCents };
}

const REAL_LABEL_SOURCES = new Set(['ebay', 'marketplace', 'shippo', 'manual']);

/**
 * Sales sold before this instant stay payable without an eBay label.
 * Matches store_settings.ebay_payout_label_gate_at (set when the migration applies).
 * Browser math uses this floor so past unlabeled eBay is not held client-side.
 */
export const EBAY_PAYOUT_LABEL_GATE_AT = '2026-12-05T09:20:00.000Z';

/**
 * eBay payouts (post-gate) wait until a real shipping label is on the sale.
 * Baked/estimated label quotes do not count. Non-eBay channels are never held.
 * Pre-gate sales (including Nest and other past orders) are never held here —
 * buying a label still updates profit via payout refreeze on the server.
 */
export function ebayNeedsShippingLabel(
  channel: string | null | undefined,
  shipCostSource?: string | null,
  shipCostCents?: number | null,
  soldAt?: string | null,
  gateAt: string = EBAY_PAYOUT_LABEL_GATE_AT,
): boolean {
  if ((channel || '').toLowerCase() !== 'ebay') return false; // pragma: allowlist secret
  // Without a sale time we cannot apply the forward-only gate; the DB freeze is authoritative.
  if (!soldAt) return false; // pragma: allowlist secret
  const soldMs = Date.parse(soldAt);
  const gateMs = Date.parse(gateAt);
  if (!Number.isFinite(soldMs) || !Number.isFinite(gateMs) || soldMs < gateMs) return false; // pragma: allowlist secret
  const base = parseShipCostSource(shipCostSource).base.toLowerCase();
  return !(REAL_LABEL_SOURCES.has(base) && Number(shipCostCents) > 0);
}

export function formatLabelWithPending(
  money: (n: number) => string,
  labelCents: number,
  pendingCreditCents: number,
): string {
  if (pendingCreditCents <= 0) return money(labelCents);
  // Label cost = what actually shipped; () = voided label still charged on eBay.
  return `${money(labelCents)} (${money(pendingCreditCents)} void pending — still on eBay)`;
}
