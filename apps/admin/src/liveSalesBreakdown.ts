import { liveSalesProfitSummary } from './payouts.ts';
import {
  splitLiveSalesShipping,
  type ShipEstimateSettings,
  type ShipPackage,
} from './cheapestShipEstimate.ts';

/** Fields from `portal_sales` needed for Live sales totals. */
export type LiveSalesBreakdownLine = {
  id?: number | null;
  ticket_key?: string | null;
  sku?: string | null;
  sold_at: string;
  channel?: string | null;
  title?: string | null;
  actor_name?: string | null;
  price_cents?: number | null;
  tax_cents?: number | null;
  card_fee_cents?: number | null;
  cost_cents?: number | null;
  profit_cents?: number | null;
  channel_fee_cents?: number | null;
  ebay_fee_cents?: number | null;
  processing_fee_cents?: number | null;
  ship_cost_cents?: number | null;
  baked_ship_cents?: number | null;
  ship_cost_source?: string | null;
  shipping_cents?: number | null;
  tax_collected_cents?: number | null;
  needs_match?: boolean;
};

/** One row from `portal_unmatched_orders`: a paid marketplace order with no Floor sale yet. */
export type UnmatchedSalesOrder = {
  id: string;
  ticket_key?: string | null;
  sku?: string | null;
  title?: string | null;
  channel?: string | null;
  at: string;
  price_cents?: number | null;
  tax_cents?: number | null;
  shipping_cents?: number | null;
  fee_cents?: number | null;
  match_status?: string | null;
};

/** Unmatched paid orders as Live sales lines. Dropship orders are tracked on the dropship desk. */
export function unmatchedSalesLines(rows: unknown): LiveSalesBreakdownLine[] {
  if (!Array.isArray(rows)) return [];
  return (rows as UnmatchedSalesOrder[])
    .filter((o) => o && o.at && o.match_status !== 'already_sold' && !/^DS-\d+/i.test(String(o.sku || '')))
    .map((o) => ({
      ticket_key: o.ticket_key || `unmatched:${o.id}`,
      sku: o.sku || null,
      sold_at: o.at,
      channel: o.channel || 'online',
      title: o.title || '',
      actor_name: 'Online',
      price_cents: o.price_cents ?? 0,
      tax_cents: o.tax_cents ?? 0,
      tax_collected_cents: o.tax_cents ?? 0,
      shipping_cents: o.shipping_cents ?? 0,
      channel_fee_cents: o.fee_cents ?? 0,
      cost_cents: null,
      profit_cents: null,
      needs_match: !!1, // pragma: allowlist secret
    }));
}

export type LiveSalesTicketRow = {
  key: string;
  total: number;
  profit: number | null;
  cost: number | null;
  channel: string;
  at: string;
  who: string;
  title: string;
  needsMatch: boolean;
};

export type LiveSalesBreakdown = {
  list: LiveSalesTicketRow[];
  orders: number;
  /** Merchandise + tax (matches desk Live Sales). */
  sales: number;
  itemCost: number | null;
  pendingCost: number;
  profit: number;
  marketplaceFees: number;
  cardFees: number;
  processingFees: number;
  /** Bought shipping labels only (ebay / shippo / manual). */
  shippingCost: number;
  /** Cheapest estimate for unlabeled ship orders (display only). */
  estShippingCost: number;
  estShippingOrders: number;
  pendingLabelCredit: number;
  buyerShipping: number;
  taxCollected: number;
  /** Sales − cost − fees − tax − free-ship labels. Buyer shipping is separate. */
  estProfitAfterLabels: number | null;
  /** Buyer-paid shipping minus the Pirate Ship label cost for those orders. */
  buyerShipProfit: number;
  /** Estimated profit after labels plus profit on buyer shipping. */
  estCombinedProfitAfterShipping: number | null;
};

/** Roll portal_sales lines into ticket totals + fee/cost/shipping breakdown. */
export function liveSalesBreakdown(
  rows: LiveSalesBreakdownLine[],
  pkgBySku: Record<string, ShipPackage> = {},
  shipSettings: ShipEstimateSettings = {},
): LiveSalesBreakdown {
  const tickets = new Map<string, LiveSalesTicketRow>();
  let marketplaceFees = 0;
  let cardFees = 0;
  let processingFees = 0;
  let buyerShipping = 0;
  let taxCollected = 0;

  for (const r of rows) {
    const id = r.ticket_key || String(r.id ?? r.sold_at);
    const lineSales = (r.price_cents ?? 0) + (r.tax_cents ?? 0);
    const existing = tickets.get(id);
    if (!existing) {
      tickets.set(id, {
        key: id,
        total: lineSales,
        profit: r.profit_cents ?? null,
        cost: r.cost_cents ?? null,
        channel: r.channel || 'floor',
        at: r.sold_at,
        who: r.actor_name || '',
        title: r.title || '',
        needsMatch: !!r.needs_match,
      });
    } else {
      existing.total += lineSales;
      if (r.profit_cents == null || existing.profit == null) existing.profit = null;
      else existing.profit += r.profit_cents;
      if (r.cost_cents == null || existing.cost == null) existing.cost = null;
      else existing.cost += r.cost_cents;
    }

    marketplaceFees += r.channel_fee_cents ?? r.ebay_fee_cents ?? 0;
    cardFees += r.card_fee_cents ?? 0;
    processingFees += r.processing_fee_cents ?? 0;
    buyerShipping += r.shipping_cents ?? 0;
    taxCollected += r.tax_collected_cents ?? r.tax_cents ?? 0;
  }

  const ship = splitLiveSalesShipping(rows, pkgBySku, shipSettings);
  const list = [...tickets.values()].sort((a, b) => (a.at < b.at ? 1 : -1));
  const profitBits = liveSalesProfitSummary(list.map((t) => ({ profitCents: t.profit, cost: t.cost })));
  const sales = list.reduce((n, t) => n + t.total, 0);
  const buyerShipProfit = buyerShipping - ship.buyerShipLabelCents;
  const estProfitAfterLabels = profitBits.itemCostCents == null
    ? null
    : sales
      - profitBits.itemCostCents
      - marketplaceFees
      - (processingFees || cardFees)
      - taxCollected
      - ship.freeShipLabelCents;
  return {
    list,
    orders: list.length,
    sales,
    itemCost: profitBits.itemCostCents,
    pendingCost: profitBits.pendingCost,
    profit: profitBits.profitCents,
    marketplaceFees,
    cardFees,
    processingFees,
    shippingCost: ship.actualLabelCents,
    estShippingCost: ship.estShippingCents,
    estShippingOrders: ship.estOrderCount,
    pendingLabelCredit: ship.pendingLabelCreditCents,
    buyerShipping,
    taxCollected,
    estProfitAfterLabels,
    buyerShipProfit,
    estCombinedProfitAfterShipping: estProfitAfterLabels == null ? null : estProfitAfterLabels + buyerShipProfit,
  };
}
