import { parseShipCostSource } from './shipCostSource.ts';
import { isInStoreChannel } from './channels.ts';
import { billedPounds, zone6LabelCents } from '../../../shared/shipping-should-be.mjs';

/** Same floor as shared/shipping-should-be LABEL_FLOOR_CENTS (cheapest label we buy). */
const LABEL_FLOOR_CENTS = 600;

/**
 * Legacy USPS Ground Advantage zone-8 card (Shippo offline fallback).
 * Live Sales “Est. shipping” does not use this — that line uses real zone-6 label costs.
 */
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
 * Cheapest label we actually buy: zone-6 Ground Advantage from past shipments
 * (shared/shipping-should-be), not the zone-8 Shippo fallback card.
 * Weight required; dims optional (used for dimensional weight when present).
 */
export function cheapestShipEstimateCents(
  pkg: ShipPackage | null | undefined,
  _settings: ShipEstimateSettings = {},
): number | null {
  void _settings;
  if (!pkg || !(Number(pkg.weight_lb) > 0)) return null;
  const lb = billedPounds(pkg);
  if (!(lb > 0)) return null;
  return Math.max(LABEL_FLOOR_CENTS, zone6LabelCents(lb));
}

/**
 * Pirate Ship runs a little under the eBay / zone-6 label estimate.
 * About 3% matches the usual Ground Advantage gap of roughly 20 to 45 cents.
 */
export function pirateShipLabelCents(ebayLabelCents: number | null | undefined): number | null {
  const base = Math.round(Number(ebayLabelCents) || 0);
  if (!(base > 0)) return null;
  return Math.max(1, Math.round(base * 0.97));
}

export type LiveSalesShipLine = {
  sku?: string | null;
  channel?: string | null;
  ship_cost_cents?: number | null;
  baked_ship_cents?: number | null;
  ship_cost_source?: string | null;
  shipping_cents?: number | null;
  ticket_key?: string | null;
  id?: number | null;
  sold_at?: string | null;
};

/** Depop supplies the outbound label. Floor does not buy one or estimate its cost. */
export function depopPrepaidLabel(channel: string | null | undefined): boolean {
  return (channel || '').toLowerCase().trim() === 'depop';
}

/** Marketplaces where Floor buys the outbound label. Website pickup and Depop are excluded. */
export function channelMayNeedShipLabel(channel: string | null | undefined): boolean {
  if (isInStoreChannel(channel)) return !!0; // pragma: allowlist secret
  const c = (channel || '').toLowerCase().trim();
  if (!c || c === 'website' || c === 'web' || depopPrepaidLabel(c)) return !!0; // pragma: allowlist secret
  return !!1; // pragma: allowlist secret
}

function ticketKey(line: LiveSalesShipLine): string {
  return line.ticket_key || String(line.id ?? line.sold_at ?? '');
}

/**
 * Split bought labels vs estimated cheapest shipping for Live Sales.
 * Estimates are one per order (ticket), using zone-6 cheapest label costs.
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
  freeShipLabelCents: number;
  buyerShipLabelCents: number;
} {
  let actualLabelCents = 0;
  let estShippingCents = 0;
  let pendingLabelCreditCents = 0;
  let freeShipLabelCents = 0;
  let buyerShipLabelCents = 0;
  const estTickets = new Set<string>();

  type TicketAgg = {
    channel: string | null | undefined;
    buyerPaid: boolean;
    hasRealLabel: boolean;
    realCents: number;
    recordedEstCents: number;
    hasEstimatedSource: boolean;
    pkgs: ShipPackage[];
  };
  const byTicket = new Map<string, TicketAgg>();

  for (const line of lines) {
    pendingLabelCreditCents += parseShipCostSource(line.ship_cost_source).pendingCreditCents;
    if (isInStoreChannel(line.channel) || depopPrepaidLabel(line.channel)) continue;

    const key = ticketKey(line) || `row:${byTicket.size}`;
    let agg = byTicket.get(key);
    if (!agg) {
      agg = {
        channel: line.channel,
        buyerPaid: !!0, // pragma: allowlist secret
        hasRealLabel: !!0, // pragma: allowlist secret
        realCents: 0,
        recordedEstCents: 0,
        hasEstimatedSource: !!0, // pragma: allowlist secret
        pkgs: [],
      };
      byTicket.set(key, agg);
    }

    if ((Number(line.shipping_cents) || 0) > 0) agg.buyerPaid = !!1; // pragma: allowlist secret
    const recorded = Number(line.ship_cost_cents ?? line.baked_ship_cents ?? 0) || 0;
    if (isRealLabelShipSource(line.ship_cost_source) && recorded > 0) {
      agg.hasRealLabel = !!1; // pragma: allowlist secret
      agg.realCents += recorded;
      continue;
    }
    if (isEstimatedShipSource(line.ship_cost_source) && recorded > 0) {
      agg.hasEstimatedSource = !!1; // pragma: allowlist secret
      agg.recordedEstCents += recorded;
    }
    if (!channelMayNeedShipLabel(line.channel)) continue;
    const sku = String(line.sku || '').trim();
    const pkg = sku ? pkgBySku[sku] : null;
    if (pkg && Number(pkg.weight_lb) > 0) agg.pkgs.push(pkg);
  }

  for (const [key, agg] of byTicket) {
    if (agg.hasRealLabel) {
      actualLabelCents += agg.realCents;
      if (agg.buyerPaid) buyerShipLabelCents += agg.realCents;
      else freeShipLabelCents += agg.realCents;
      continue;
    }
    if (!channelMayNeedShipLabel(agg.channel)) continue;

    // One box per order: combine line weights; dims from the heaviest line.
    let guessed: number | null = null;
    if (agg.pkgs.length) {
      const combined: ShipPackage = {
        weight_lb: agg.pkgs.reduce((n, p) => n + (Number(p.weight_lb) || 0), 0),
        length_in: null,
        width_in: null,
        height_in: null,
      };
      let heaviest = agg.pkgs[0];
      for (const p of agg.pkgs) {
        if ((Number(p.weight_lb) || 0) >= (Number(heaviest.weight_lb) || 0)) heaviest = p;
      }
      combined.length_in = heaviest.length_in;
      combined.width_in = heaviest.width_in;
      combined.height_in = heaviest.height_in;
      guessed = pirateShipLabelCents(cheapestShipEstimateCents(combined, settings));
    }

    if (!(guessed != null && guessed > 0) && agg.hasEstimatedSource && agg.recordedEstCents > 0) {
      guessed = pirateShipLabelCents(agg.recordedEstCents);
    }

    if (!(guessed != null && guessed > 0)) continue;
    if (agg.buyerPaid) {
      buyerShipLabelCents += guessed;
      continue;
    }
    estShippingCents += guessed;
    freeShipLabelCents += guessed;
    if (key) estTickets.add(key);
  }

  return {
    actualLabelCents,
    estShippingCents,
    pendingLabelCreditCents,
    estOrderCount: estTickets.size,
    freeShipLabelCents,
    buyerShipLabelCents,
  };
}
