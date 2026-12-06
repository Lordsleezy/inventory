/**
 * Free-shipping eBay asks: bake $10–$15 ship into the list price.
 *
 * Brand-new reference = cheapest online big-name store (Walmart / Target /
 * Amazon / Home Depot / …), not inflated MSRP.
 *
 * Maximize profit under that ceiling — not a flat half-retail rule:
 *   deodorant ~$30 Walmart → ~$15 item + $10 ship ≈ $25
 *   ~$80 brand-new        → ~$50 item + $10 ship ≈ $60
 *
 * Cost assumed $9; fees ~13%. Collectibles unchanged.
 */
import { roundUpEnding, ebayPriceCents, ebayFeeCents } from "../netlify/lib/ebay-price.mjs";
import { parseListingSpecs } from "../netlify/lib/listing-copy.mjs";
import { isCollectible } from "../netlify/lib/ebay-listing-standards.mjs";

export const COST_CENTS = 900;
export const FEE_PCT = 13.25;
export const PER_ORDER_CENTS = 40;
export const ENDING = 99;
/** Thin profit OK when free-shipping a deal — Paul's ~$25 deodorant math clears ~$2. */
export const MIN_PROFIT_CENTS = 200;
export const MIN_DELTA_CENTS = 200;
export const FLAG = "ebay_price_sanity_reprice";

/** First-party / big-box US retailers Paul means by "online big name store". */
export const BIG_BOX_RE =
  /\b(wal-?mart|target|amazon|best\s*buy|bestbuy|home\s*depot|homedepot|lowe'?s|lowes|costco|sam'?s\s*club|samsclub|kohls|macy'?s|macys|wayfair|staples|office\s*depot|officedepot|walgreens|cvs|bed\s*bath|ulta|nordstrom|ikea|container\s*store|bj'?s|bjs)\b/i;

const EXTRA_COLLECTIBLE =
  /\b(vinyl|lp\b|33\s*rpm|45\s*rpm|phonograph|trading\s*cards?|sports\s*cards?|topps|panini|bowman|donruss|pokemon|pokémon|yu-?gi-?oh|\bmtg\b|funko|action\s*figures?|figurines?|comic\s*books?|\bcomics?\b|booster\s*pack|graded\s*card|psa\s*\d|hot\s*wheels|star\s*wars|power\s*rangers?|gundam|transformers|lego\b|matchbox|die.?cast|naboo|jedi|stormtrooper|tusken|sporting\s*news|conlon|\bsigned\b|autograph|framed\s+(jersey|tank|shirt)|wwe\s+halloween|beanie\s*babies)\b/i;

export function skipCollectible(unit) {
  if (unit?.is_collectible === !!1) return !!1;
  if (isCollectible(unit)) return !!1;
  const blob = `${unit?.title || ""} ${unit?.brand || ""} ${unit?.category || ""} ${unit?.internal_category || ""}`;
  return EXTRA_COLLECTIBLE.test(blob);
}

function positiveCents(n) {
  const v = Math.round(Number(n) || 0);
  return v >= 300 ? v : null;
}

function offerCents(offer) {
  if (!offer || typeof offer !== "object") return null;
  if (offer.price_cents != null) return positiveCents(offer.price_cents);
  if (offer.price != null) return positiveCents(Math.round(Number(offer.price) * 100));
  return null;
}

function offerBlob(offer) {
  return `${offer?.store || ""} ${offer?.merchant || ""} ${offer?.merchant_domain || ""} ${offer?.domain || ""} ${offer?.url || ""}`;
}

/** First-party big-box US pages only — skip Canada / random 3P marketplace noise. */
export function isBigBoxOffer(offer) {
  const blob = offerBlob(offer);
  if (!blob.trim()) return !!0;
  if (/\.ca\b|canada|marketplace|3rd\s*part|third\s*part|newegg\s*canada/i.test(blob)) return !!0;
  return BIG_BOX_RE.test(blob);
}

/**
 * Cheapest big-box street price from offer rows (UPCitemdb, receive retail_prices, etc.).
 */
export function cheapestBigBoxCents(offers) {
  const cents = (Array.isArray(offers) ? offers : [])
    .filter(isBigBoxOffer)
    .map(offerCents)
    .filter(Boolean);
  return cents.length ? Math.min(...cents) : null;
}

/**
 * Floor / listing_specs fallbacks when we have no live big-box offer.
 * Prefer street lows over inflated MSRP.
 */
export function floorRetailCents(unit) {
  const specs = parseListingSpecs(unit?.listing_specs) || {};
  const mp = specs.marketplace_pricing || {};
  const street = [
    mp.lowest_retail_usd != null ? Math.round(Number(mp.lowest_retail_usd) * 100) : null,
    mp.current_typical_retail_usd != null ? Math.round(Number(mp.current_typical_retail_usd) * 100) : null,
    specs.retail_cents,
    specs.current_retail_usd != null ? Math.round(Number(specs.current_retail_usd) * 100) : null,
  ]
    .map(positiveCents)
    .filter(Boolean);
  if (street.length) return Math.min(...street);

  const msrp = [
    unit?.msrp_cents,
    specs.manifest_unit_retail_cents,
    specs.msrp_cents,
    mp.highest_retail_usd != null ? Math.round(Number(mp.highest_retail_usd) * 100) : null,
  ]
    .map(positiveCents)
    .filter(Boolean);
  return msrp.length ? Math.min(...msrp) : null;
}

/**
 * Brand-new reference: hydrated big-box price → Floor street/MSRP → commodity estimate.
 * `unit.big_box_retail_cents` is filled by the run script from UPC / cache lookups.
 */
export function retailCents(unit) {
  const hydrated = positiveCents(unit?.big_box_retail_cents);
  if (hydrated) return hydrated;

  const specs = parseListingSpecs(unit?.listing_specs) || {};
  const fromSpecs =
    cheapestBigBoxCents(specs.retail_prices) ||
    cheapestBigBoxCents(specs.marketplace_pricing?.retail_prices) ||
    cheapestBigBoxCents(specs.marketplace_pricing?.sources);
  if (fromSpecs) return fromSpecs;

  return floorRetailCents(unit);
}

/** Street/Walmart-ish retail when Floor has no MSRP / big-box hit. */
export function estimateRetailCents(unit) {
  const blob = `${unit?.title || ""} ${unit?.brand || ""} ${unit?.model || ""} ${unit?.category || ""}`.toLowerCase();
  const pack =
    blob.match(/(\d+)\s*-?\s*packs?\b/) ||
    blob.match(/\b(\d+)\s*-?\s*counts?\b/) ||
    blob.match(/\b(\d+)\s*-?\s*ct\b/) ||
    blob.match(/\((\d+)\s*-?\s*count\)/);
  const n = pack ? Number(pack[1]) : null;
  // Paul: Dove 4-pack deodorant ~$30 at Walmart.
  if (/deodorant|antiperspirant/.test(blob)) return n && n >= 3 ? 3000 : 1500;
  if (/2032|2025|2016|cr2032/.test(blob) && /batter/.test(blob)) return n && n >= 6 ? 2000 : 1200;
  if (/batter(y|ies)/.test(blob) && /aa\b|aaa\b|9v|d\b|c\b/.test(blob)) return n && n >= 8 ? 2000 : 1400;
  if (/toothpaste/.test(blob)) return n && n >= 3 ? 1800 : 1000;
  if (/micellar|facial cleansing|makeup wipe|baby wipe|wipes\b/.test(blob)) return n && n >= 2 ? 1800 : 1500;
  if (/nitrile|exam glove|latex glove/.test(blob)) return n && n >= 100 ? 2200 : n && n >= 50 ? 1800 : 1500;
  if (/diaper|swaddler/.test(blob)) return 3200;
  if (/mattress pad/.test(blob)) return /queen|king/.test(blob) ? 4000 : 3000;
  if (/heating pad/.test(blob)) return 3500;
  if (/insole/.test(blob)) return 2000;
  if (/curtain|sheer panel|blackout/.test(blob)) return 3500;
  if (/storage bin|mini bin/.test(blob)) return n && n >= 6 ? 2500 : 1500;
  if (/lotion|shampoo|soap|razor/.test(blob)) return 1500;
  if (/garment steamer|steamer/.test(blob)) return 6000;
  return null;
}

/**
 * Always free ship; Paul: bake only $10–$15 into the ask (not real freight quotes).
 * Light goods $10, mid $12, heavy $15 — never more for this pricing model.
 */
export function shipCoverCents(unit) {
  const lb = Number(unit?.package_weight_lb) || 0;
  if (lb > 8) return 1500;
  if (lb > 3) return 1200;
  return 1000;
}

export function profitAfterFreeShip(priceCents, { costCents = COST_CENTS, shipCents }) {
  const price = Math.round(Number(priceCents) || 0);
  const fee = ebayFeeCents(price, FEE_PCT, PER_ORDER_CENTS);
  return price - fee - Math.round(Number(shipCents) || 0) - Math.round(Number(costCents) || 0);
}

export function profitableFloorCents(shipCents, minProfitCents = MIN_PROFIT_CENTS) {
  let floor = ebayPriceCents({
    floorCents: COST_CENTS,
    labelCents: shipCents,
    bufferCents: 0,
    mode: "free",
    feePct: FEE_PCT,
    perOrderCents: PER_ORDER_CENTS,
    ending: ENDING,
  });
  while (profitAfterFreeShip(floor, { shipCents }) < minProfitCents) {
    floor = roundUpEnding(floor + 100, ENDING);
    if (floor > 50000) break;
  }
  return floor;
}

/**
 * Item portion of the deal (before baking ship) — maximize profit vs cheapest brand-new.
 * Paul: ~$30 → 50%; ~$80 → ~$50 item (62.5%); higher retail eases toward ~70%.
 */
export function keepFraction(retailCentsValue, condition) {
  const r = Math.round(Number(retailCentsValue) || 0);
  let keep;
  if (r <= 3000) keep = 0.5;
  else if (r <= 8000) keep = 0.5 + (0.625 - 0.5) * ((r - 3000) / (8000 - 3000));
  else if (r <= 20000) keep = 0.625 + (0.7 - 0.625) * ((r - 8000) / (20000 - 8000));
  else keep = 0.7;

  const cond = String(condition || "");
  if (/^new\b/i.test(cond) && !/open/i.test(cond)) keep = Math.min(0.75, keep + 0.05);
  else if (/used/i.test(cond)) keep = Math.max(0.4, keep - 0.08);
  return keep;
}

/**
 * Free-ship list price ≈ (cheapestBrandNew × keep) + shipCover.
 * Deodorant: $30 × 0.5 + $10 = $25. Mid ~$80 × 0.625 + $10 = $60.
 */
export function dealListCents(retail, shipCents, condition) {
  const item = Math.round(Number(retail) * keepFraction(retail, condition));
  return roundUpEnding(item + Math.round(Number(shipCents) || 0), ENDING);
}

/** Hard ceiling: free-ship ask must stay under cheapest brand-new. */
export function underBrandNewCents(retail) {
  const r = Math.round(Number(retail) || 0);
  if (!(r > 0)) return null;
  // At least $1 under brand-new, and never above 95% of brand-new.
  return roundUpEnding(Math.min(r - 100, Math.round(r * 0.95)), ENDING);
}

/**
 * Plan a corrected free-ship ask. Collectibles unchanged.
 * Prefer max profit under cheapest big-box brand-new + baked ship.
 */
export function planPriceSanity(unit) {
  if (skipCollectible(unit)) return null;
  const ask = Math.round(Number(unit?.ask_cents) || 0);
  if (!(ask > 0)) return null;

  const shipCents = shipCoverCents(unit);
  const floor = profitableFloorCents(shipCents);
  let retail = retailCents(unit);
  const estimated = !retail ? estimateRetailCents(unit) : null;
  // Commodity anchors (deodorant ~$30 Walmart) beat a stale low Floor MSRP.
  const commodity = estimateRetailCents(unit);
  if (commodity && (!retail || retail < commodity)) {
    retail = commodity;
  } else if (!retail && estimated) {
    retail = estimated;
  }

  let target;
  let reason;
  if (retail) {
    const deal = dealListCents(retail, shipCents, unit?.condition);
    const ceiling = underBrandNewCents(retail);
    // Max profit under brand-new — never list at/above cheapest big-box new.
    const capped = Math.min(deal, ceiling ?? deal);

    if (ask >= retail || (ceiling != null && ask > ceiling + 25)) {
      // Over brand-new: cut to max-profit deal under brand-new (never above it).
      target = capped >= floor ? Math.max(floor, capped) : ceiling ?? capped;
      // If even ceiling loses money on free ship, still cut under brand-new —
      // but refuse a cut that lands below the profitable floor when ask is already
      // under brand-new (handled below). Here ask is over retail, so cut.
      reason = "cut_over_retail";
    } else if (capped < floor) {
      // Brand-new is below free-ship economics — do not raise above retail to hit floor.
      return null;
    } else {
      target = Math.max(floor, capped);
      if (ask > target + MIN_DELTA_CENTS) {
        reason = "cut_toward_deal";
      } else if (ask < target - MIN_DELTA_CENTS) {
        reason = "raise_underpriced";
      } else {
        return null;
      }
    }
    // Never publish a free-ship ask that can't clear cost+ship+min profit when we
    // have room under brand-new; if we don't, keep the under-retail cut anyway.
    if (target < floor && ceiling != null && ceiling >= floor) {
      target = floor;
    }
  } else {
    if (
      ask >= 4500 &&
      /deodorant|batter|toothpaste|wipe|glove|diaper|pad\b|lotion|soap|shampoo|detergent|tissue|sachet|gummy|vitamin|insole|curtain|bin\b|organizer|storage|cleanser|micellar|steamer/i.test(
        `${unit?.title || ""} ${unit?.brand || ""}`,
      )
    ) {
      // No MSRP commodity with stacked bumps — pull to floor + small premium (~$25 band).
      target = roundUpEnding(Math.max(floor, 2499), ENDING);
      reason = "cut_commodity_no_retail";
    } else if (ask < floor - 25 && ask >= 2000) {
      target = floor;
      reason = "raise_below_floor";
    } else if (ask >= 8000) {
      // No retail but clearly expensive — leave alone rather than guess a raise.
      return null;
    } else {
      return null;
    }
  }

  if (Math.abs(target - ask) < MIN_DELTA_CENTS) return null;
  const profit = profitAfterFreeShip(target, { shipCents });
  return {
    ask_cents: target,
    old_ask_cents: ask,
    retail_cents: retail || null,
    retail_estimated: Boolean(estimated) || (Boolean(commodity) && retail === commodity && !unit?.big_box_retail_cents),
    ship_cents: shipCents,
    floor_cents: floor,
    profit_cents: profit,
    reason,
    delta_cents: target - ask,
  };
}
