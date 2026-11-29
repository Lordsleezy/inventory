/**
 * Storewide: used goods with MSRP/retail under $100 → ask at 30% off (70% of retail).
 * Raises Floor asks that are below the target; never cuts items already higher.
 * Syncs eBay offers to the new Floor ask.
 *
 *   node --experimental-strip-types scripts/fix-used-under-100-msrp.mjs
 *   node --experimental-strip-types scripts/fix-used-under-100-msrp.mjs --apply
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { patchEbayListing } from "../netlify/lib/listing-manager.mjs";
import { isUsedCondition } from "./fix-manifest-msrp-pricing.mjs";

const APPLY = process.argv.includes("--apply");
const SKIP_EBAY = process.argv.includes("--skip-ebay");
const PACE_MS = 700;
const MSRP_CAP_CENTS = 10000; // under $100
const USED_OFF = 0.7; // 30% off

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function usedUnder100AskCents(retailCents) {
  const retail = Math.round(Number(retailCents) || 0);
  if (!(retail > 0) || retail >= MSRP_CAP_CENTS) return null;
  return Math.round(retail * USED_OFF);
}

/**
 * Retail reference for the under-$100 used rule.
 * Prefer the highest credible retail that is still under $100 (sheet MSRP / catalog /
 * Amazon), so a $119 list MSRP with a $95 street retail still prices as a sub-$100 deal.
 */
export function effectiveRetailCents(unit) {
  const specs = unit.listing_specs && typeof unit.listing_specs === "object" ? unit.listing_specs : {};
  const candidates = [
    unit.msrp_cents,
    specs.manifest_unit_retail_cents,
    specs.msrp_cents,
    specs.retail_cents,
  ]
    .map((n) => Math.round(Number(n) || 0))
    .filter((n) => n > 0);
  const under100 = candidates.filter((n) => n < MSRP_CAP_CENTS);
  if (under100.length) return Math.max(...under100);
  return null;
}

async function loadUnits(sb, storeId) {
  const out = [];
  let from = 0;
  const page = 1000;
  for (;;) {
    const { data, error } = await sb
      .from("units")
      .select(
        "sku,title,brand,condition,state,ask_cents,msrp_cents,listing_specs,listed_on,acquisition_cost_cents,qty_on_hand",
      )
      .eq("store_id", storeId)
      .in("state", ["available", "reserved", "listed", "delisted"])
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
  const units = await loadUnits(sb, storeId);

  const patches = [];
  for (const unit of units) {
    if (!isUsedCondition(unit.condition)) continue;
    const retail = effectiveRetailCents(unit);
    const target = usedUnder100AskCents(retail);
    if (target == null) continue;
    const ask = Math.round(Number(unit.ask_cents) || 0);
    if (ask >= target - 25) continue; // already at/above 30% off

    const specs = { ...(unit.listing_specs && typeof unit.listing_specs === "object" ? unit.listing_specs : {}) };
    specs.used_under_100_priced_at = new Date().toISOString();
    specs.used_under_100_retail_cents = retail;
    specs.used_under_100_rule = "used_30_off_msrp_under_100";
    if (!(unit.msrp_cents > 0) && retail > 0) {
      // Stamp Floor MSRP when we derived it from listing specs.
      // Keep existing msrp when present.
    }

    patches.push({
      sku: unit.sku,
      ask_cents: target,
      msrp_cents: unit.msrp_cents > 0 ? unit.msrp_cents : retail,
      listing_specs: specs,
      _meta: {
        oldAsk: ask,
        retail,
        title: unit.title,
        condition: unit.condition,
        listed_on: unit.listed_on || [],
      },
    });
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        patches: patches.length,
        ebay_syncs: patches.filter((p) => (p._meta.listed_on || []).includes("ebay")).length,
        sample: patches.slice(0, 20).map((p) => ({
          sku: p.sku,
          ask: `${p._meta.oldAsk}→${p.ask_cents}`,
          retail: p._meta.retail,
          cond: p._meta.condition,
          title: String(p._meta.title || "").slice(0, 50),
        })),
      },
      null,
      2,
    ),
  );

  if (!APPLY) {
    console.log("Re-run with --apply to write Floor (+ eBay unless --skip-ebay).");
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
      console.log("floor_ok", sku, (_meta.oldAsk / 100).toFixed(2), "→", (fields.ask_cents / 100).toFixed(2));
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
    if (!(patch._meta.listed_on || []).includes("ebay")) continue;
    const result = await patchEbayListing(storeId, {
      sku: patch.sku,
      priceCents: patch.ask_cents,
      syncFloorAsk: false,
    });
    if (result?.ok) {
      ebayOk++;
      console.log("ebay_ok", patch.sku, (patch.ask_cents / 100).toFixed(2));
    } else {
      ebayFail++;
      console.error("ebay_fail", patch.sku, result?.error || result);
    }
    await sleep(PACE_MS);
  }
  console.log({ ebayOk, ebayFail });
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("fix-used-under-100-msrp.mjs")) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
