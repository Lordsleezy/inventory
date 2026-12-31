/**
 * Flat +$10 on eBay asks above $20, but never push the ask to or above known retail.
 * Pure planner — no network.
 */

export const PLUS_10_THRESHOLD_CENTS = 2000; // strictly over $20
export const PLUS_10_BUMP_CENTS = 1000;
export const PLUS_10_FLAG = "ebay_plus_10_over_20_retail";

/** Best retail/MSRP cents we know on the unit (null when unknown). */
export function retailCentsForPlus10(unit) {
  const specs =
    unit?.listing_specs && typeof unit.listing_specs === "object" ? unit.listing_specs : {};
  const cands = [
    unit?.msrp_cents,
    unit?.big_box_retail_cents,
    specs.manifest_unit_retail_cents,
    specs.msrp_cents,
    specs.retail_cents,
    specs.current_retail_usd != null ? Math.round(Number(specs.current_retail_usd) * 100) : null,
  ]
    .map((n) => Math.round(Number(n) || 0))
    .filter((n) => n > 0);
  if (!cands.length) return null;
  return Math.max(...cands);
}

/**
 * @returns {null | { skip: string, retail_cents?: number|null }}
 *          | { add_cents: number, next_ask_cents: number, retail_cents: number|null, reason: string }}
 */
export function planEbayPlus10Over20(unit) {
  const specs =
    unit?.listing_specs && typeof unit.listing_specs === "object" ? unit.listing_specs : {};
  if (specs[PLUS_10_FLAG]) return { skip: "already_bumped" };

  const listed = Array.isArray(unit?.listed_on) ? unit.listed_on.map((c) => String(c).toLowerCase()) : [];
  if (!listed.includes("ebay")) return { skip: "not_on_ebay" };

  const ask = Math.round(Number(unit?.ask_cents) || 0);
  if (!(ask > PLUS_10_THRESHOLD_CENTS)) return { skip: "at_or_under_20" };

  const retail = retailCentsForPlus10(unit);
  const next = ask + PLUS_10_BUMP_CENTS;
  if (retail != null && next >= retail) {
    return { skip: "would_meet_or_exceed_retail", retail_cents: retail };
  }

  return {
    add_cents: PLUS_10_BUMP_CENTS,
    next_ask_cents: next,
    retail_cents: retail,
    reason: retail != null ? "plus_10_under_retail" : "plus_10_no_retail",
  };
}
