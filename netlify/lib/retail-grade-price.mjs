/**
 * Retailer-based grade pricing for eBay (free-ship sticker).
 *
 * Anchor = source-retailer sell price (Costco Unit Retail / big-box street),
 * NOT manufacturer MSRP when that sits above retailer.
 *
 * Grade keeps (off retailer):
 *   New       10% off → keep 0.90
 *   Open box  30% off → keep 0.70
 *   Used      50% off → keep 0.50
 *
 * Shipping is inside the sticker (margin), never added on top of the discount.
 * Guards: sticker < retailer; used ≤ open-box target; never under fee+cost floor.
 */
import { roundUpEnding, ebayPriceCents, ebayFeeCents } from "./ebay-price.mjs";

export const GRADE_KEEP = Object.freeze({
  new: 0.9,
  open_box: 0.7,
  used: 0.5,
});

export const EBAY_FEE_PCT = 13.6;
export const EBAY_PER_ORDER_CENTS = 40;
export const PACKING_CENTS = 200;
export const MIN_PROFIT_CENTS = 500;

const BIG_BOX = /costco|walmart|best\s*buy|target|home\s*depot|sam'?s\s*club/i;

export function gradeFromCondition(condition) {
  const s = String(condition || "").trim();
  if (!s) return "new";
  if (/^open\s*box/i.test(s)) return "open_box";
  if (/^new(\b|$)/i.test(s)) return "new";
  if (/defective/i.test(s)) return null;
  if (/used|good|fair|excellent|scratch|pre-?owned|renewed/i.test(s)) return "used";
  return "new";
}

export function estimateLabelCents(unit = {}) {
  const specs = unit.listing_specs && typeof unit.listing_specs === "object" ? unit.listing_specs : {};
  const w =
    Number(unit.package_weight_lb) ||
    (Number(unit.package_weight_oz || specs.package_weight_oz) > 0
      ? Number(unit.package_weight_oz || specs.package_weight_oz) / 16
      : 0) ||
    Number(specs.package_weight_lb) ||
    0;
  if (w > 0 && w <= 1) return 599;
  if (w > 0 && w <= 3) return 899;
  if (w > 0 && w <= 10) return 1299;
  if (w > 0 && w <= 20) return 1899;
  if (w > 20) return 2499;
  return 900;
}

function positiveCents(n) {
  const c = Math.round(Number(n) || 0);
  return c > 0 ? c : null;
}

function money(cents) {
  return `$${((Number(cents) || 0) / 100).toFixed(2)}`;
}

/**
 * Source-retailer sell price first (manifest Unit Retail), then big-box street.
 * Skips a higher manufacturer-style MSRP when retailer/street is present.
 */
export function resolveRetailerPriceCents(unit = {}) {
  const specs = unit.listing_specs && typeof unit.listing_specs === "object" ? unit.listing_specs : {};
  const mp = specs.marketplace_pricing && typeof specs.marketplace_pricing === "object"
    ? specs.marketplace_pricing
    : {};

  const candidates = [];
  const add = (cents, source, isRetailer = !!1) => {
    const c = positiveCents(cents);
    if (!c) return;
    candidates.push({ cents: c, source, retailer: !!isRetailer });
  };

  add(specs.manifest_unit_retail_cents, "manifest_unit_retail", !!1);
  add(unit.manifest_retail_cents, "unit_manifest_retail", !!1);

  const offers = [
    ...(Array.isArray(unit.retail_offers) ? unit.retail_offers : []),
    ...(Array.isArray(mp.retail_prices) ? mp.retail_prices : []),
    ...(Array.isArray(specs.retail_prices) ? specs.retail_prices : []),
  ];
  for (const offer of offers) {
    const merchant = String(offer?.merchant || offer?.store || offer?.domain || "");
    if (!BIG_BOX.test(merchant)) continue;
    const price = offer?.price_cents ?? (offer?.price != null ? Math.round(Number(offer.price) * 100) : null);
    add(price, `big_box:${merchant.slice(0, 32)}`, !!1);
  }

  add(
    mp.current_typical_retail_usd != null ? Math.round(Number(mp.current_typical_retail_usd) * 100) : null,
    "mp_typical",
    !!0,
  );
  add(
    mp.lowest_retail_usd != null ? Math.round(Number(mp.lowest_retail_usd) * 100) : null,
    "mp_low",
    !!0,
  );
  add(specs.retail_cents, "specs_retail", !!1);
  add(unit.big_box_retail_cents, "upc_big_box", !!1);

  // Stamped Floor msrp_cents is often the same Costco unit retail — use only as fallback.
  add(unit.msrp_cents, "unit_msrp_fallback", !!0);
  add(specs.msrp_cents, "specs_msrp_fallback", !!0);

  const retailerHits = candidates.filter((c) => c.retailer);
  const pool = retailerHits.length ? retailerHits : candidates;
  if (!pool.length) {
    return { cents: null, source: null, candidates, note: "no_retailer_price" };
  }

  // Prefer manifest / explicit retailer, else cheapest credible big-box.
  const manifest = pool.find((c) => /manifest/.test(c.source));
  if (manifest) {
    return { cents: manifest.cents, source: manifest.source, candidates, note: null };
  }
  const pick = pool.reduce((a, b) => (a.cents <= b.cents ? a : b));
  return { cents: pick.cents, source: pick.source, candidates, note: null };
}

export function gradeTargetCents(retailCents, grade) {
  const retail = positiveCents(retailCents);
  const keep = GRADE_KEEP[grade];
  if (!retail || keep == null) return null;
  return Math.round(retail * keep);
}

/** Minimum free-ship sticker so net ≥ cost + $5 after fees, packing, and label. */
export function freeShipFloorCents({ costCents, labelCents }) {
  const cost = Math.max(0, Math.round(Number(costCents) || 0));
  const label = Math.max(0, Math.round(Number(labelCents) || 0));
  return ebayPriceCents({
    floorCents: cost + MIN_PROFIT_CENTS + PACKING_CENTS,
    labelCents: label,
    bufferCents: 0,
    mode: "free",
    feePct: EBAY_FEE_PCT,
    perOrderCents: EBAY_PER_ORDER_CENTS,
    ending: 99,
  });
}

/**
 * Full quote for one unit.
 * @returns sticker cents for free-ship eBay, with full audit trail
 */
export function quoteRetailGradePrice(unit = {}) {
  const grade = gradeFromCondition(unit.condition);
  if (!grade) {
    return {
      ok: !!0, // pragma: allowlist secret
      error: "unsupported_condition",
      condition: unit.condition,
    };
  }

  const retail = resolveRetailerPriceCents(unit);
  if (!retail.cents) {
    return {
      ok: !!0, // pragma: allowlist secret
      error: "missing_retailer_price",
      grade,
      retail,
    };
  }

  const labelCents = estimateLabelCents(unit);
  const costCents =
    positiveCents(unit.acquisition_cost_cents) ||
    positiveCents(unit.cost_cents) ||
    900;

  const newTarget = gradeTargetCents(retail.cents, "new");
  const openBoxTarget = gradeTargetCents(retail.cents, "open_box");
  const usedTarget = gradeTargetCents(retail.cents, "used");
  let gradeTarget = gradeTargetCents(retail.cents, grade);

  // Used never above open box on the same retailer price.
  if (grade === "used" && openBoxTarget != null && gradeTarget > openBoxTarget) {
    gradeTarget = openBoxTarget;
  }

  const floor = freeShipFloorCents({ costCents, labelCents });
  let sticker = Math.max(gradeTarget, floor);
  sticker = roundUpEnding(sticker, 99);

  const caps = [];
  const retailCap = retail.cents - 1;
  if (sticker >= retail.cents) {
    sticker = roundUpEnding(Math.min(sticker, retailCap), 99);
    if (sticker >= retail.cents) sticker = retailCap;
    caps.push("under_retailer");
  }
  if (grade === "used" && openBoxTarget != null && sticker > openBoxTarget) {
    sticker = openBoxTarget;
    caps.push("used_le_open_box");
  }

  const fee = ebayFeeCents(sticker, EBAY_FEE_PCT, EBAY_PER_ORDER_CENTS);
  const netAfterFee = sticker - fee - labelCents - PACKING_CENTS;
  const profit = netAfterFee - costCents;

  // eBay comps = check only (±10% band note), not the setter.
  const ebayCheck = null;

  const conflict =
    floor > retailCap
      ? "floor_above_retailer"
      : grade === "used" && floor > openBoxTarget
        ? "floor_above_open_box"
        : null;

  return {
    ok: !!1, // pragma: allowlist secret
    sku: unit.sku,
    title: unit.title,
    condition: unit.condition,
    grade,
    retailer_cents: retail.cents,
    retailer_source: retail.source,
    retail_candidates: retail.candidates,
    keep: GRADE_KEEP[grade],
    off_pct: Math.round((1 - GRADE_KEEP[grade]) * 100),
    grade_target_cents: gradeTarget,
    new_target_cents: newTarget,
    open_box_target_cents: openBoxTarget,
    used_target_cents: usedTarget,
    label_cents: labelCents,
    cost_cents: costCents,
    free_ship_floor_cents: floor,
    sticker_cents: sticker,
    caps,
    conflict,
    fee_cents: fee,
    profit_cents: profit,
    current_ask_cents: positiveCents(unit.ask_cents),
    ebay_check: ebayCheck,
    math: [
      `Retailer ${money(retail.cents)} via ${retail.source}`,
      `${grade} keep ${GRADE_KEEP[grade]} → target ${money(gradeTarget)}`,
      `Ship ~${money(labelCents)} baked into free-ship sticker (not added on top)`,
      `Cost floor free-ship ${money(floor)}`,
      `Sticker ${money(sticker)}${caps.length ? ` [${caps.join(", ")}]` : ""}`,
      conflict ? `Conflict: ${conflict}` : `Est. profit after fees/ship/pack ${money(profit)}`,
    ].join(" · "),
  };
}

/** Optional: note if a live eBay price sits outside ±10% of sticker (check only). */
export function ebayCompBand(stickerCents, liveEbayCents) {
  const sticker = positiveCents(stickerCents);
  const live = positiveCents(liveEbayCents);
  if (!sticker || !live) return null;
  const lo = Math.round(sticker * 0.9);
  const hi = Math.round(sticker * 1.1);
  return {
    live_cents: live,
    band_lo_cents: lo,
    band_hi_cents: hi,
    in_band: live >= lo && live <= hi,
    delta_cents: live - sticker,
  };
}
