import { parseShipCostSource } from './shipCostSource.ts';
import { isInStoreChannel } from './channels.ts';

/** USPS Ground Advantage–style zone 8 tiers (store default). Used when Shippo isn't quoted yet. */
export const DEFAULT_SHIP_TIERS: { max_lb: number; cents: number }[] = [
  { max_lb: 1, cents: 1365 },
  { max_lb: 2, cents: 1980 },
  { max_lb: 3, cents: 2315 },
  { max_lb: 5, cents: 2745 },
  { max_lb: 10, cents: 4085 },
  { max_lb: 20, cents: 7215 },
  { max_lb: 30, cents: 12030 },
  { max_lb: 40, cents: 14790 },
  { max_lb: 50, cents: 17125 },
  { max_lb: 60, cents: 19000 },
  { max_lb: 70, cents: 20430 },
];

export const DEFAULT_OVERSIZE_CENTS = 30175;

const REAL_LABEL_SOURCES = new Set(['ebay', 'marketplace', 'shippo', 'manual']);
const EST_LABEL_SOURCES = new Set(['estimated', 'baked']);

export type ShipPackage = {
  weight_lb?: number | null;
  length_in?: number | null;
  width_in?: number | null;
  height_in?: number | null;
};

export type ShipEstimateSettings = {
  manual_shipping_tiers?: { max_lb: number; cents: number }[];
  manual_oversize_cents?: number;
};

export function isRealLabelShipSource(source: string | null | undefined): boolean {
  const base = parseShipCostSource(source).base.toLowerCase();
  return REAL_LABEL_SOURCES.has(base);
}

export function isEstimatedShipSource(source: string | null | undefined): boolean {
  const base = parseShipCostSource(source).base.toLowerCase();
  return EST_LABEL_SOURCES.has(base);
}

/**
 * Cheapest offline USPS Ground Advantage estimate from billable weight + dims.
 * Matches netlify/lib/shippo.mjs fallbackRate (zone 8). Null when package is incomplete.
 */
export function cheapestShipEstimateCents(
  pkg: ShipPackage | null | undefined,
  settings: ShipEstimateSettings = {},
): number | null {
  const actual = Number(pkg?.weight_lb);
  const dims = [Number(pkg?.length_in), Number(pkg?.width_in), Number(pkg?.height_in)];
  if (!(actual > 0) || dims.some((n) => !(n > 0))) return null;
  const roundedVolume = dims.reduce((n, d) => n * Math.ceil(d), 1);
  const dimWeight = roundedVolume > 1728 ? Math.ceil(roundedVolume / 139) : 0;
  const billable = Math.max(Math.ceil(actual), dimWeight, 1);
  const tiers = Array.isArray(settings.manual_shipping_tiers) && settings.manual_shipping_tiers.length
    ? settings.manual_shipping_tiers
    : DEFAULT_SHIP_TIERS;
  const tier = tiers.find((t) => Number(t.max_lb) >= billable);
  if (!tier || billable > 70) return null;
  const longest = Math.max(...dims);
  const lengthGirth = longest + 2 * (dims.reduce((a, b) => a + b, 0) - longest);
  if (lengthGirth > 130) return null;
  let cents = Number(tier.cents);
  if (!Number.isFinite(cents) || cents <= 0) return null;
  if (lengthGirth > 108) cents = Number(settings.manual_oversize_cents || DEFAULT_OVERSIZE_CENTS);
  else {
    if (longest > 30) cents += 1000;
    else if (longest > 22) cents += 450;
    if (roundedVolume > 3456) cents += 2100;
  }
  return cents;
}

export type LiveSalesShipLine = {
  sku?: string | null;
  channel?: string | null;
  ship_cost_cents?: number | null;
  baked_ship_cents?: number | null;
  ship_cost_source?: string | null;
  ticket_key?: string | null;
  id?: number | null;
  sold_at?: string | null;
};

/** Marketplaces that ship from Floor; website pickup is excluded from weight guesses. */
export function channelMayNeedShipLabel(channel: string | null | undefined): boolean {
  if (isInStoreChannel(channel)) return !!0; // pragma: allowlist secret
  const c = (channel || '').toLowerCase().trim();
  if (!c || c === 'website' || c === 'web') return !!0; // pragma: allowlist secret
  return !!1; // pragma: allowlist secret
}

/**
 * Split bought labels vs estimated cheapest shipping for Live Sales.
 * Estimated line covers baked/estimated ledger quotes and weight-tier guesses when source is none.
 * Does not change profit math — display only.
 */
export function splitLiveSalesShipping(
  lines: LiveSalesShipLine[],
  pkgBySku: Record<string, ShipPackage> = {},
  settings: ShipEstimateSettings = {},
): {
  actualLabelCents: number;
  estShippingCents: number;
  pendingLabelCreditCents: number;
  estOrderCount: number;
} {
  let actualLabelCents = 0;
  let estShippingCents = 0;
  let pendingLabelCreditCents = 0;
  const estTickets = new Set<string>();

  for (const line of lines) {
    const ticket = line.ticket_key || String(line.id ?? line.sold_at ?? '');
    const pending = parseShipCostSource(line.ship_cost_source).pendingCreditCents;
    pendingLabelCreditCents += pending;

    if (isInStoreChannel(line.channel)) continue;

    const recorded = Number(line.ship_cost_cents ?? line.baked_ship_cents ?? 0) || 0;
    if (isRealLabelShipSource(line.ship_cost_source) && recorded > 0) {
      actualLabelCents += recorded;
      continue;
    }

    if (isEstimatedShipSource(line.ship_cost_source) && recorded > 0) {
      estShippingCents += recorded;
      if (ticket) estTickets.add(ticket);
      continue;
    }

    // No real label yet — cheapest weight/dims estimate for ship marketplaces.
    if (!channelMayNeedShipLabel(line.channel)) continue;
    const sku = String(line.sku || '').trim();
    const guessed = cheapestShipEstimateCents(sku ? pkgBySku[sku] : null, settings);
    if (guessed != null && guessed > 0) {
      estShippingCents += guessed;
      if (ticket) estTickets.add(ticket);
    }
  }

  return {
    actualLabelCents,
    estShippingCents,
    pendingLabelCreditCents,
    estOrderCount: estTickets.size,
  };
}
