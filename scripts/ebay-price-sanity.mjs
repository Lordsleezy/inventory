/**
 * Free-shipping eBay asks: bake realistic ship into the list price.
 *
 * Brand-new reference = cheapest online big-name store (Walmart / Target /
 * Amazon / Home Depot / …), ignoring clearance outliers.
 *
 * Deal ladder under brand-new (item keep + baked ship):
 *   deodorant ~$30 → ~$25
 *   ~$80 brand-new → ~$60
 *   ~$250 Nest     → ~$70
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
 * Street cents for an offer. Ignore deep flash prices that sit under half of
 * the merchant's own list price (Best Buy Nest $87.99 vs list $249.99).
 */
export function streetOfferCents(offer) {
  const price = offerCents(offer);
  if (!price) return null;
  const listRaw = offer?.list_price ?? offer?.listPrice ?? null;
  const list =
    listRaw != null && listRaw !== ""
      ? positiveCents(Math.round(Number(listRaw) * (Number(listRaw) < 1000 ? 100 : 1)))
      : null;
  if (list && price <= list * 0.6) return null;
  return price;
}

/**
 * Cheapest big-box street price, dropping clearance outliers that are
 * far below the pack (wrong SKU / flash noise like Nest at $88).
 */
export function cheapestBigBoxCents(offers) {
  const cents = (Array.isArray(offers) ? offers : [])
    .filter(isBigBoxOffer)
    .map(streetOfferCents)
    .filter(Boolean);
  if (!cents.length) return null;
  if (cents.length === 1) return cents[0];
  const med = medianCents(cents);
  // Nest/Sonicare: drop Amazon/flash lows that sit well under the pack median.
  const kept = cents.filter((c) => c >= med * 0.75);
  return Math.min(...(kept.length ? kept : cents));
}

/**
 * Collect every retail candidate we know for a unit (for audit + cross-check).
 * `unit.retail_offers` / `unit.big_box_retail_cents` are filled by the run script.
 */
export function retailCandidates(unit) {
  const specs = parseListingSpecs(unit?.listing_specs) || {};
  const mp = specs.marketplace_pricing || {};
  const out = [];
  const add = (cents, source) => {
    const c = positiveCents(cents);
    if (c) out.push({ cents: c, source });
  };

  const offers = [
    ...(Array.isArray(unit?.retail_offers) ? unit.retail_offers : []),
    ...(Array.isArray(specs.retail_prices) ? specs.retail_prices : []),
    ...(Array.isArray(mp.retail_prices) ? mp.retail_prices : []),
    ...(Array.isArray(mp.sources) ? mp.sources : []),
  ];
  for (const offer of offers) {
    if (!isBigBoxOffer(offer)) continue;
    const c = streetOfferCents(offer);
    if (c) add(c, `big_box:${(offer.merchant || offer.store || offer.domain || "offer").toString().slice(0, 40)}`);
  }

  add(unit?.big_box_retail_cents, "upc_big_box");
  add(unit?.amazon_retail_cents, "amazon");
  add(mp.lowest_retail_usd != null ? Math.round(Number(mp.lowest_retail_usd) * 100) : null, "mp_low");
  add(mp.current_typical_retail_usd != null ? Math.round(Number(mp.current_typical_retail_usd) * 100) : null, "mp_typical");
  add(mp.highest_retail_usd != null ? Math.round(Number(mp.highest_retail_usd) * 100) : null, "mp_high");
  add(specs.retail_cents, "specs_retail");
  add(specs.current_retail_usd != null ? Math.round(Number(specs.current_retail_usd) * 100) : null, "specs_current");
  add(unit?.msrp_cents, "unit_msrp");
  add(specs.manifest_unit_retail_cents, "manifest_retail");
  add(specs.msrp_cents, "specs_msrp");
  add(estimateRetailCents(unit), "commodity_estimate");
  return out;
}

/**
 * Pick brand-new cents with Nest-style guardrails:
 * - Prefer live big-box cluster (cheapest after dropping outlier lows)
 * - Reject a lone flash low that sits far under MSRP / typical / Amazon
 * - Prefer marketplace typical when Floor MSRP looks understated vs street
 */
export function resolveBrandNewRetail(unit) {
  const candidates = retailCandidates(unit);
  const bySource = Object.fromEntries(candidates.map((c) => [c.source, c.cents]));
  const bigBoxOnly = candidates.filter((c) => String(c.source).startsWith("big_box:"));
  const rejected = [];

  if (bigBoxOnly.length >= 2) {
    const picked = cheapestBigBoxCents(bigBoxOnly.map((c) => ({ merchant: c.source.slice(8), price_cents: c.cents })));
    if (picked) {
      return {
        cents: picked,
        source: "big_box_cluster",
        candidates,
        rejected,
      };
    }
  }

  if (bigBoxOnly.length === 1) {
    const alone = bigBoxOnly[0].cents;
    const anchor = Math.max(
      ...[bySource.unit_msrp, bySource.mp_typical, bySource.mp_high, bySource.amazon, bySource.manifest_retail]
        .filter(Boolean)
        .concat([0]),
    );
    if (anchor >= 300 && alone < anchor * 0.75) {
      rejected.push({ cents: alone, source: bigBoxOnly[0].source, reason: "lone_big_box_outlier_low" });
    } else {
      return { cents: alone, source: bigBoxOnly[0].source, candidates, rejected };
    }
  }

  if (bySource.upc_big_box) {
    const alone = bySource.upc_big_box;
    const anchor = Math.max(
      ...[bySource.unit_msrp, bySource.mp_typical, bySource.mp_high, bySource.amazon].filter(Boolean).concat([0]),
    );
    if (!(anchor >= 300 && alone < anchor * 0.75)) {
      return { cents: alone, source: "upc_big_box", candidates, rejected };
    }
    rejected.push({ cents: alone, source: "upc_big_box", reason: "upc_big_box_outlier_low" });
  }

  // Floor / Amazon / estimate pack — drop lows far under the reliable anchor (Nest $88 vs $350).
  const reliable = Math.max(
    ...[bySource.unit_msrp, bySource.mp_typical, bySource.mp_high, bySource.amazon, bySource.manifest_retail, bySource.specs_msrp]
      .filter(Boolean)
      .concat([0]),
  );
  const pool = [];
  for (const key of ["mp_typical", "mp_low", "amazon", "specs_retail", "specs_current", "unit_msrp", "manifest_retail", "specs_msrp", "mp_high"]) {
    const cents = bySource[key];
    if (!cents) continue;
    // Nest bug: mp_low/typical $88 vs MSRP/Amazon ~$350 — drop the bogus low.
    // Keep MSRP/high/amazon even when they disagree; street lows must clear the anchor.
    if (reliable >= 300 && cents < reliable * 0.75 && /mp_low|mp_typical|specs_retail|specs_current/.test(key)) {
      rejected.push({ cents, source: key, reason: "below_75pct_of_reliable_anchor" });
      continue;
    }
    pool.push({ cents, source: key });
  }

  // Prefer street/typical over a stale understated MSRP when street is clearly higher (Brio $500 vs $213).
  const streetish = pool.filter((p) => /mp_typical|mp_low|amazon|specs_retail|specs_current/.test(p.source));
  const msrpish = pool.filter((p) => /msrp|manifest|mp_high/.test(p.source));
  if (streetish.length && msrpish.length) {
    const streetMin = Math.min(...streetish.map((p) => p.cents));
    const msrpMin = Math.min(...msrpish.map((p) => p.cents));
    if (streetMin > msrpMin * 1.35) {
      return { cents: streetMin, source: streetish.find((p) => p.cents === streetMin).source, candidates, rejected };
    }
  }

  if (pool.length) {
    // Cheapest remaining validated candidate.
    pool.sort((a, b) => a.cents - b.cents);
    return { cents: pool[0].cents, source: pool[0].source, candidates, rejected };
  }

  if (bySource.commodity_estimate) {
    return { cents: bySource.commodity_estimate, source: "commodity_estimate", candidates, rejected };
  }

  return { cents: null, source: null, candidates, rejected };
}

/** @deprecated use resolveBrandNewRetail — kept for callers/tests */
export function floorRetailCents(unit) {
  return resolveBrandNewRetail(unit).cents;
}

/**
 * Brand-new reference after cross-checking every available source.
 * Commodity anchors (deodorant ~$30) still beat a stale low Floor MSRP.
 */
export function retailCents(unit) {
  const resolved = resolveBrandNewRetail(unit);
  let retail = resolved.cents;
  const commodity = estimateRetailCents(unit);
  if (commodity && (!retail || retail < commodity)) return commodity;
  return retail;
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
 * ITEM portion before baking ship — Paul's ladder, not 80% of retail:
 *   ~$30 deodorant → 50% item + $10 ship ≈ $25
 *   ~$80 mid       → 62.5% item + $10 ship ≈ $60
 *   ~$250 Nest     → ~24% item + $10 ship ≈ $70
 */
export function keepFraction(retailCentsValue, condition) {
  const r = Math.round(Number(retailCentsValue) || 0);
  let keep;
  if (r <= 3000) keep = 0.5;
  else if (r <= 8000) keep = 0.5 + (0.625 - 0.5) * ((r - 3000) / (8000 - 3000));
  else if (r <= 25000) keep = 0.625 + (0.28 - 0.625) * ((r - 8000) / (25000 - 8000));
  else keep = 0.3;

  const cond = String(condition || "");
  if (/^new\b/i.test(cond) && !/open/i.test(cond)) keep = Math.min(0.7, keep + 0.05);
  else if (/used/i.test(cond)) keep = Math.max(0.2, keep - 0.03);
  return keep;
}

/**
 * Free-ship ask ≈ (brandNew × itemKeep) + shipCover.
 * Deodorant $30→$25, mid $80→$60, Nest ~$250→~$70.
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
 * Max profit under a mild deal vs cheapest big-box brand-new.
 */
export function planPriceSanity(unit) {
  if (skipCollectible(unit)) return null;
  const ask = Math.round(Number(unit?.ask_cents) || 0);
  if (!(ask > 0)) return null;

  const shipCents = shipCoverCents(unit);
  const floor = profitableFloorCents(shipCents);
  const resolved = resolveBrandNewRetail(unit);
  let retail = resolved.cents;
  const commodity = estimateRetailCents(unit);
  if (commodity && (!retail || retail < commodity)) {
    retail = commodity;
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
      if (ceiling != null && ask < ceiling - MIN_DELTA_CENTS && ask < retail * 0.7) {
        target = ceiling;
        reason = "raise_underpriced";
      } else {
        return null;
      }
    } else {
      // Target the deal ladder — raise underpriced AND cut asks that climbed too high.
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
    retail_source: commodity && retail === commodity ? "commodity_estimate" : resolved.source,
    retail_estimated: Boolean(commodity && retail === commodity),
    retail_rejected: resolved.rejected || [],
    ship_cents: shipCents,
    floor_cents: floor,
    profit_cents: profit,
    reason,
    delta_cents: target - ask,
  };
}
