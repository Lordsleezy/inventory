/**
 * Free-shipping eBay asks: bake realistic ship into the list price.
 *
 * Brand-new reference = cheapest online big-name store (Walmart / Target /
 * Amazon / Home Depot / …), ignoring clearance outliers.
 *
 * Maximize profit while staying a *mild* deal — not Black Friday:
 *   deodorant ~$30 Walmart → ~$25 (~17% under)
 *   Nest ~$88–$170 brand-new → ~80% of that street (e.g. ~$70 on ~$88)
 *
 * Ship cover: ~$10 light, ~$15 mid, ~$20 bulky/heavy (carts, cabinets).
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
  /\b(wal-?mart|target|amazon|best\s*buy|bestbuy|home\s*depot|homedepot|lowe'?s|lowes|costco|sam'?s\s*club|samsclub|kohl'?s|macy'?s|macys|wayfair|staples|office\s*depot|officedepot|walgreens|cvs|bed\s*bath|ulta|nordstrom|ikea|container\s*store|bj'?s|bjs|brandsmart)\b/i;

const EXTRA_COLLECTIBLE =
  /\b(vinyl|lp\b|33\s*rpm|45\s*rpm|phonograph|trading\s*cards?|sports\s*cards?|topps|panini|bowman|donruss|pokemon|pokémon|yu-?gi-?oh|\bmtg\b|funko|action\s*figures?|figurines?|comic\s*books?|\bcomics?\b|booster\s*pack|graded\s*card|psa\s*\d|hot\s*wheels|star\s*wars|power\s*rangers?|gundam|transformers|lego\b|matchbox|die.?cast|naboo|jedi|stormtrooper|tusken|sporting\s*news|conlon|\bsigned\b|autograph|framed\s+(jersey|tank|shirt)|wwe\s+halloween|beanie\s*babies)\b/i;

const BULKY_RE =
  /\b(cart|cabinet|dresser|shelf|shelving|rack|furniture|mirror\s+cabinet|trash\s+can|step\s+can|air\s*fryer|heater|fan\b|boot|boots|massager|ice\s*maker|faucet)\b/i;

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

function medianCents(cents) {
  const s = [...cents].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

/**
 * Cheapest big-box street price, dropping clearance outliers that are
 * far below the pack (wrong SKU / flash noise).
 */
export function cheapestBigBoxCents(offers) {
  const cents = (Array.isArray(offers) ? offers : [])
    .filter(isBigBoxOffer)
    .map(offerCents)
    .filter(Boolean);
  if (!cents.length) return null;
  if (cents.length === 1) return cents[0];
  const med = medianCents(cents);
  const kept = cents.filter((c) => c >= med * 0.55);
  return Math.min(...(kept.length ? kept : cents));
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

export function isBulky(unit) {
  const lb = Number(unit?.package_weight_lb) || 0;
  const l = Number(unit?.package_length_in) || 0;
  const w = Number(unit?.package_width_in) || 0;
  const h = Number(unit?.package_height_in) || 0;
  const volume = l * w * h;
  const blob = `${unit?.title || ""} ${unit?.category || ""}`;
  if (BULKY_RE.test(blob)) return !!1;
  if (lb >= 10) return !!1;
  if (volume >= 2000) return !!1; // e.g. 24×16×10 cart
  return !!0;
}

/**
 * Always free ship. Bake ship into ask:
 *   light ~$10, mid ~$15, bulky/heavy ~$20 (Paul: cart is ~$20 to ship).
 */
export function shipCoverCents(unit) {
  const lb = Number(unit?.package_weight_lb) || 0;
  if (isBulky(unit) || lb > 8) return 2000;
  if (lb > 3) return 1500;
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
 * Free-ship ask as a fraction of brand-new — mild deal, max profit.
 * Paul: not Black Friday. Deodorant $30 → ~$25 (~83%). Nest-like ~80%.
 */
export function keepFraction(retailCentsValue, condition) {
  const r = Math.round(Number(retailCentsValue) || 0);
  // Total free-ship ask / brand-new. Shallow discount.
  let keep = r <= 4000 ? 0.83 : 0.8;

  const cond = String(condition || "");
  if (/^new\b/i.test(cond) && !/open/i.test(cond)) keep = Math.min(0.88, keep + 0.03);
  else if (/used/i.test(cond)) keep = Math.max(0.72, keep - 0.05);
  return keep;
}

/**
 * Mild free-ship deal ≈ brandNew × keep (ship already reflected in keep band + floor).
 * Deodorant: $30 × 0.83 ≈ $25. Nest on $88 × 0.80 ≈ $70.
 */
export function dealListCents(retail, shipCents, condition) {
  void shipCents; // ship raises the profitable floor; deal band is % of brand-new.
  return roundUpEnding(Math.round(Number(retail) * keepFraction(retail, condition)), ENDING);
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
 * Max profit under a mild deal vs cheapest big-box brand-new.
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
      // Over brand-new: cut to mild deal under brand-new (never above it).
      target = capped >= floor ? Math.max(floor, capped) : ceiling ?? capped;
      reason = "cut_over_retail";
    } else if (capped < floor) {
      // Brand-new is below free-ship economics — do not raise above retail to hit floor.
      // If ask is already a mild deal under retail, leave it; if ask is a fire-sale
      // below both floor and deal band, raise as high as ceiling allows.
      if (ceiling != null && ask < ceiling - MIN_DELTA_CENTS && ask < retail * 0.7) {
        target = ceiling;
        reason = "raise_underpriced";
      } else {
        return null;
      }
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
      // No MSRP commodity with stacked bumps — pull to ~$25 deal band.
      target = roundUpEnding(Math.max(floor, 2499), ENDING);
      reason = "cut_commodity_no_retail";
    } else if (ask < floor - 25 && ask >= 2000) {
      target = floor;
      reason = "raise_below_floor";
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
