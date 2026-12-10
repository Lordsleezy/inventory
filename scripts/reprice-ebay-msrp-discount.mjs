/**
 * DEPRECATED deepener — kept so old flags/tests resolve, but no longer
 * slashes toward 60% off. Paul: >50% off is too cheap; use ebay-price-sanity
 * (~30% off brand-new, raise deep discounts, cut over-retail) instead.
 *
 * If still invoked: only deepen thin (≤20% off) asks toward **30% off** MSRP
 * (keep 70%), never below half of retail, while staying profitable.
 *
 *   node --experimental-strip-types scripts/reprice-ebay-msrp-discount.mjs
 *   node --experimental-strip-types scripts/reprice-ebay-msrp-discount.mjs --apply
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { patchEbayListing } from "../netlify/lib/listing-manager.mjs";
import { parseListingSpecs } from "../netlify/lib/listing-copy.mjs";
import { ebayPriceCents, ebayFeeCents, fallbackLabelCents, roundUpEnding } from "../netlify/lib/ebay-price.mjs";
import { sheetSkuSet, shouldSkipSheetLockedSku } from "../netlify/lib/sheet-price-lock.mjs";

const APPLY = process.argv.includes("--apply");
const SKIP_EBAY = process.argv.includes("--skip-ebay");
const PACE_MS = 700;

const FEE_PCT = 13.25;
const PER_ORDER_CENTS = 40;
const ENDING = 99;
const MIN_ASK_CENTS = 3000; // leave under $30 alone (buyer-pays ship band)
const MAX_THIN_OFF = 0.2; // only ≤20% off MSRP (or over MSRP)
const TARGET_KEEP = 0.7; // deepen only to ~30% off — never 60% off
const MIN_KEEP = 0.5; // hard floor: never below half of retail
const COST_ELEC_CENTS = 3100;
const COST_OTHER_CENTS = 900;
const MIN_PROFIT_CENTS = 500; // at least $5 after fee + ship + cost
const FLAG = "ebay_msrp_30_off_reprice";

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function isElec31Cost(unit) {
  const blob = `${unit.title || ""} ${unit.brand || ""} ${unit.model || ""} ${unit.category || ""} ${
    unit.internal_category || ""
  }`.toLowerCase();
  return /headphone|earbud|ear.?bud|headset|earphone|speaker|soundbar|soundcore|boom\b|jbl\b|marshall|power.?bank|battery pack|portable charger|wifi|wi-fi|router|mesh|modem|orbi|nighthawk|nest wifi|eero|extender|access point|gateway|network/.test(
    blob,
  );
}

export function retailCentsForReprice(unit) {
  const specs = parseListingSpecs(unit.listing_specs) || {};
  const cands = [
    unit.msrp_cents,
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

export function shipCoverCents(unit) {
  const label = fallbackLabelCents({
    length_in: Number(unit.package_length_in) || 0,
    width_in: Number(unit.package_width_in) || 0,
    height_in: Number(unit.package_height_in) || 0,
    weight_lb: Number(unit.package_weight_lb) || 0,
  });
  if (!(Number(label) >= 0)) return 500;
  return Math.max(500, Math.round(label));
}

export function profitAfterFreeShip(priceCents, { costCents, shipCents }) {
  const price = Math.round(Number(priceCents) || 0);
  const fee = ebayFeeCents(price, FEE_PCT, PER_ORDER_CENTS);
  return price - fee - Math.round(Number(shipCents) || 0) - Math.round(Number(costCents) || 0);
}

/**
 * Deepen a thin MSRP ask toward 30% off, never below half of retail or the
 * free-ship profitable floor. Returns null when the unit should be left alone.
 */
export function planMsrpDiscountReprice(unit) {
  const ask = Math.round(Number(unit.ask_cents) || 0);
  if (!(ask >= MIN_ASK_CENTS)) return null;
  const retail = retailCentsForReprice(unit);
  if (!(retail > 0)) return null;

  const off = 1 - ask / retail;
  // Thin discount (≤20% off) or priced above MSRP.
  if (off > MAX_THIN_OFF + 1e-9) return null;

  const costCents = isElec31Cost(unit) ? COST_ELEC_CENTS : COST_OTHER_CENTS;
  const shipCents = shipCoverCents(unit);
  const dealOff = roundUpEnding(Math.round(retail * TARGET_KEEP), ENDING);
  const halfFloor = roundUpEnding(Math.round(retail * MIN_KEEP), ENDING);
  let floor = ebayPriceCents({
    floorCents: costCents,
    labelCents: shipCents,
    bufferCents: 0,
    mode: "free",
    feePct: FEE_PCT,
    perOrderCents: PER_ORDER_CENTS,
    ending: ENDING,
  });
  while (profitAfterFreeShip(floor, { costCents, shipCents }) < MIN_PROFIT_CENTS) {
    floor = roundUpEnding(floor + 100, ENDING);
    if (floor > ask + 50000) break;
  }

  let target = Math.max(dealOff, halfFloor, floor);
  while (profitAfterFreeShip(target, { costCents, shipCents }) < MIN_PROFIT_CENTS) {
    target = roundUpEnding(target + 100, ENDING);
    if (target >= ask) break;
  }

  if (!(target < ask - 25)) return null;
  const profit = profitAfterFreeShip(target, { costCents, shipCents });
  if (profit < MIN_PROFIT_CENTS) return null;

  return {
    ask_cents: target,
    retail_cents: retail,
    old_ask_cents: ask,
    cost_cents: costCents,
    ship_cents: shipCents,
    sixty_off_cents: dealOff, // legacy field name; value is now ~30% off
    deal_off_cents: dealOff,
    floor_cents: floor,
    profit_cents: profit,
    off_before: off,
    off_after: 1 - target / retail,
    elec31: costCents === COST_ELEC_CENTS,
  };
}

async function loadEbayUnits(sb, storeId) {
  const out = [];
  let from = 0;
  const page = 1000;
  for (;;) {
    const { data, error } = await sb
      .from("units")
      .select(
        "sku,title,brand,model,condition,ask_cents,msrp_cents,qty_on_hand,listed_on,listing_specs,category,internal_category,package_length_in,package_width_in,package_height_in,package_weight_lb,state",
      )
      .eq("store_id", storeId)
      .in("state", ["available", "reserved", "listed"])
      .contains("listed_on", ["ebay"])
      .range(from, from + page - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < page) break;
    from += page;
  }
  return out;
}

async function main() {
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const storeId = stores[0].id;
  const units = await loadEbayUnits(sb, storeId);

  const patches = [];
  const lockedSkus = sheetSkuSet();
  const skipped = { under_30: 0, no_retail: 0, already_deep: 0, no_cut: 0, already_flagged: 0, sheet_lock: 0 };
  for (const unit of units) {
    if (shouldSkipSheetLockedSku(unit.sku, { skuSet: lockedSkus })) {
      skipped.sheet_lock++;
      continue;
    }
    const ask = Math.round(Number(unit.ask_cents) || 0);
    if (!(ask >= MIN_ASK_CENTS)) {
      skipped.under_30++;
      continue;
    }
    const retail = retailCentsForReprice(unit);
    if (!retail) {
      skipped.no_retail++;
      continue;
    }
    if (1 - ask / retail > MAX_THIN_OFF + 1e-9) {
      skipped.already_deep++;
      continue;
    }
    const specs = parseListingSpecs(unit.listing_specs) || {};
    if (specs[FLAG]) {
      skipped.already_flagged++;
      continue;
    }
    const plan = planMsrpDiscountReprice(unit);
    if (!plan) {
      skipped.no_cut++;
      continue;
    }
    const nextSpecs = {
      ...specs,
      [FLAG]: true, // pragma: allowlist secret
      ebay_msrp_60_off_at: new Date().toISOString(),
      ebay_msrp_60_off_from_cents: plan.old_ask_cents,
      ebay_msrp_60_off_retail_cents: plan.retail_cents,
      ebay_msrp_60_off_cost_cents: plan.cost_cents,
      ebay_msrp_60_off_ship_cents: plan.ship_cents,
      free_ship_cover_baked: true, // pragma: allowlist secret
      free_ship_cover_cents: plan.ship_cents,
      ship_plus_5_above_20: true, // pragma: allowlist secret
      ship_plus_5_from_cents: Math.max(0, plan.ask_cents - plan.ship_cents),
    };
    patches.push({
      sku: unit.sku,
      ask_cents: plan.ask_cents,
      msrp_cents: unit.msrp_cents > 0 ? unit.msrp_cents : plan.retail_cents,
      listing_specs: nextSpecs,
      _meta: { ...plan, title: unit.title, listed_on: unit.listed_on || [] },
    });
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        ebay_units: units.length,
        patches: patches.length,
        skipped,
        sample: patches.slice(0, 25).map((p) => ({
          sku: p.sku,
          title: String(p._meta.title || "").slice(0, 48),
          ask: `${(p._meta.old_ask_cents / 100).toFixed(2)}→${(p.ask_cents / 100).toFixed(2)}`,
          retail: (p._meta.retail_cents / 100).toFixed(2),
          off: `${(p._meta.off_before * 100).toFixed(1)}%→${(p._meta.off_after * 100).toFixed(1)}%`,
          cost: p._meta.cost_cents / 100,
          ship: (p._meta.ship_cents / 100).toFixed(2),
          profit: (p._meta.profit_cents / 100).toFixed(2),
          elec31: p._meta.elec31,
        })),
      },
      null,
      2,
    ),
  );

  if (!APPLY) {
    console.log("Re-run with --apply to write Floor (+ eBay unless --skip-ebay). Free shipping stays.");
    return;
  }

  let floorOk = 0;
  let floorFail = 0;
  for (const patch of patches) {
    const { sku, _meta, ...fields } = patch;
    const { error } = await sb
      .from("units")
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq("store_id", storeId)
      .eq("sku", sku);
    if (error) {
      floorFail++;
      console.error("floor_fail", sku, error.message);
    } else {
      floorOk++;
    }
  }
  console.log({ floorOk, floorFail });

  if (SKIP_EBAY) {
    console.log("Skipped eBay sync.");
    return;
  }

  let ebayOk = 0;
  let ebayFail = 0;
  for (const patch of patches) {
    const result = await patchEbayListing(storeId, {
      sku: patch.sku,
      priceCents: patch.ask_cents,
      syncFloorAsk: false, // pragma: allowlist secret
    });
    if (result?.ok) {
      ebayOk++;
      if (ebayOk % 25 === 0) console.log("ebay_progress", ebayOk);
    } else {
      ebayFail++;
      console.error("ebay_fail", patch.sku, result?.error || result);
    }
    await sleep(PACE_MS);
  }
  console.log({ ebayOk, ebayFail, note: "free shipping kept" });
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith("reprice-ebay-msrp-discount.mjs")
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
