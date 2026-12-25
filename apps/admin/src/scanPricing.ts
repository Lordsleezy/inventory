/** Category default acquisition costs (cents) — same as Floor Amazon / payout defaults. */
export function categoryDefaultCostCents(input: {
  title?: string | null;
  brand?: string | null;
  model?: string | null;
  category?: string | null;
  isCollectible?: boolean;
}): { cents: number; label: string } {
  if (input.isCollectible) return { cents: 0, label: 'collectible ($0)' };
  const blob = `${input.category || ''} ${input.title || ''} ${input.brand || ''} ${input.model || ''}`.toLowerCase();
  if (/fridge|refrigerator|dishwasher/.test(blob)) return { cents: 25000, label: 'fridge/dishwasher default ($250)' };
  if (/mattress|box.?spring/.test(blob)) return { cents: 30000, label: 'mattress default ($300)' };
  if (/collectible|trading.?card|funko|pokemon card/.test(blob)) return { cents: 0, label: 'collectible ($0)' };
  return { cents: 900, label: 'general default ($9)' };
}

/** Rough label estimate from weight (buyer-pays ship; used in fee-on-shipping floor math). */
export function estimateShipLabelCents(weightLb: number | null | undefined): number {
  const w = Number(weightLb);
  if (!Number.isFinite(w) || w <= 0) return 900;
  if (w <= 1) return 599;
  if (w <= 3) return 899;
  if (w <= 10) return 1299;
  if (w <= 20) return 1899;
  return 2499;
}

/** Marketplace fee rate used for listing floors and “buyer pays the fee” gross-up. */
export const EBAY_RATE = 0.136;
export const EBAY_FIXED_CENTS = 40;
const PACKING_CENTS = 200;
const MIN_PROFIT_CENTS = 500;

export type PriceFloor = {
  floorCents: number;
  costCents: number;
  shipCents: number;
  packingCents: number;
  feeCents: number;
  profitCents: number;
  costIsEstimate: boolean;
  costLabel: string;
  mathLine: string;
};

/**
 * Listing-pipeline floor: list price so store nets ≥ cost + $5 after marketplace fees,
 * packing, and fee-on-buyer-shipping (same idea as vendoo `storePrice(cost+5, ebayFee, …)`).
 */
export function priceFloorCents(opts: {
  costCents: number | null;
  weightLb?: number | null;
  title?: string | null;
  brand?: string | null;
  model?: string | null;
  category?: string | null;
  isCollectible?: boolean;
}): PriceFloor {
  const def = categoryDefaultCostCents(opts);
  const costIsEstimate = opts.costCents == null || !Number.isFinite(opts.costCents);
  const costCents = costIsEstimate ? def.cents : Math.max(0, Math.round(opts.costCents!));
  const shipCents = estimateShipLabelCents(opts.weightLb);
  const netNeeded = costCents + MIN_PROFIT_CENTS; // cost + $5
  // Buyer pays label; fee still applies to shipping → shippingInNumerator = rate * label
  const shippingInNumerator = Math.round(EBAY_RATE * shipCents);
  const gross =
    (netNeeded + PACKING_CENTS + shippingInNumerator + EBAY_FIXED_CENTS) / (1 - EBAY_RATE);
  const floorCents = Math.max(599, Math.ceil(gross));
  const feeCents = Math.round(floorCents * EBAY_RATE) + EBAY_FIXED_CENTS;
  const money = (c: number) => `$${(c / 100).toFixed(2)}`;
  return {
    floorCents,
    costCents,
    shipCents,
    packingCents: PACKING_CENTS,
    feeCents,
    profitCents: MIN_PROFIT_CENTS,
    costIsEstimate,
    costLabel: costIsEstimate ? def.label : 'entered cost',
    mathLine: `Floor ${money(floorCents)} = ${costIsEstimate ? def.label : money(costCents)} + fees ~${money(feeCents)} + ship fee-on-label ~${money(shippingInNumerator)} + packing ${money(PACKING_CENTS)} + $5 profit (grossed up for ${Math.round(EBAY_RATE * 1000) / 10}% marketplace fee)`,
  };
}

/** Floor grades that sell as used (not New / Open box / Defective). */
export function isUsedCondition(condition: string | null | undefined): boolean {
  const s = String(condition || "").trim();
  if (!s) return false;
  if (/^new(\b|$)/i.test(s) || /^open\s*box/i.test(s) || /defective/i.test(s)) return false;
  return /used|good|fair|excellent|scratch|pre-?owned|renewed/i.test(s);
}

/**
 * Used goods with MSRP under $100: ask = 30% off MSRP (70% of retail).
 * Keeps a deal vs retail while leaving room for cost + free-ship + fees.
 */
export function usedAskFromMsrpCents(
  retailCents: number | null | undefined,
  condition?: string | null,
): number | null {
  const retail = Math.round(Number(retailCents) || 0);
  if (!(retail > 0) || retail >= 10000) return null;
  // Require an explicit used grade — blank condition keeps the New/Open-box 10% path.
  if (!isUsedCondition(condition)) return null;
  const ask = Math.round(retail * 0.7);
  return ask > 0 ? ask : null;
}

/**
 * Catalog retail suggestion.
 * Used + MSRP under $100 → 30% off; otherwise ≈30% off retail (.99 endings).
 * Never at/over retail, never under the fee+ship+$5 floor, never >50% off.
 */
export function suggestAskCents(
  retailCents: number | null,
  floor: PriceFloor,
  condition?: string | null,
): number | null {
  if (retailCents == null || !(retailCents > 0)) return null;
  const usedUnder100 = usedAskFromMsrpCents(retailCents, condition);
  let price =
    usedUnder100 != null
      ? usedUnder100
      : Math.ceil((Math.round(retailCents * 0.7) + 1) / 100) * 100 - 1;
  price = Math.max(price, floor.floorCents, 599, Math.round(retailCents * 0.5));
  if (price >= retailCents) price = retailCents - 1;
  return price > 0 ? price : null;
}

/**
 * Manifest Unit Retail is the sheet MSRP (not sale/refund).
 * Receive auto-ask = 10% off for New/Open box; Used under $100 MSRP = 30% off.
 */
export function manifestAskFromRetailCents(
  retailCents: number | null | undefined,
  condition?: string | null,
): number | null {
  const retail = Math.round(Number(retailCents) || 0);
  if (!(retail > 0)) return null;
  const used = usedAskFromMsrpCents(retail, condition);
  if (used != null) return used;
  const ask = Math.round(retail * 0.9);
  return ask > 0 ? ask : null;
}

/** Empty ask, or a zero placeholder the clerk never typed. */
export function askIsBlank(value: string | null | undefined): boolean {
  const raw = String(value ?? "").trim();
  if (!raw) return !!1; // pragma: allowlist secret
  const n = Number(raw.replace(/[$,]/g, ""));
  if (!Number.isFinite(n)) return !!0; // pragma: allowlist secret
  return !(n > 0); // pragma: allowlist secret
}

/** Dollars string for the ask field (`71.99`), or '' when retail is missing. */
export function manifestAskDollars(
  retailCents: number | null | undefined,
  condition?: string | null,
): string {
  const ask = manifestAskFromRetailCents(retailCents, condition);
  return ask == null ? "" : (ask / 100).toFixed(2);
}

/** Rough eBay marketplace fee on an ask price (same rate/fixed cents as the listing floor). */
export function ebayFeeCents(askCents: number): number {
  if (!Number.isFinite(askCents) || askCents <= 0) return 0;
  return Math.round(askCents * EBAY_RATE) + EBAY_FIXED_CENTS;
}

/**
 * Gross up a handwritten net so the buyer pays ~13.6% + 40¢ marketplace fee.
 * Result ends in .99 when possible.
 */
export function askWithEbayFeePassedThrough(desiredNetCents: number): number {
  const net = Math.round(Number(desiredNetCents) || 0);
  if (!(net > 0)) return 0;
  const raw = Math.ceil((net + EBAY_FIXED_CENTS) / (1 - EBAY_RATE));
  const dollars = Math.floor(raw / 100);
  let ask = dollars * 100 + 99;
  if (ask < raw) ask += 100;
  return Math.max(599, ask);
}

/**
 * Pick an MSRP for list/“was” price: first positive candidate wins
 * (sheet Retail, Floor msrp, sibling, UPC, then current eBay as last resort).
 */
export function pickMsrpCents(...candidates: Array<number | null | undefined>): number | null {
  for (const c of candidates) {
    const n = Math.round(Number(c) || 0);
    if (n > 0) return n;
  }
  return null;
}

/** Ask minus cost minus estimated eBay fees. Null when cost is unknown. */
export function profitAfterFeesCents(askCents: number | null | undefined, costCents: number | null | undefined): number | null {
  if (askCents == null || !Number.isFinite(askCents) || askCents <= 0) return null;
  if (costCents == null || !Number.isFinite(costCents)) return null;
  return Math.round(askCents) - Math.round(costCents) - ebayFeeCents(askCents);
}
