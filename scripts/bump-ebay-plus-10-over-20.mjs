/**
 * Add $10 to every eBay ask above $20, unless that would meet or exceed known retail.
 * Idempotent via listing_specs.ebay_plus_10_over_20_retail. Syncs eBay to the new ask.
 *
 *   node --experimental-strip-types scripts/bump-ebay-plus-10-over-20.mjs
 *   node --experimental-strip-types scripts/bump-ebay-plus-10-over-20.mjs --apply
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { patchEbayListing } from "../netlify/lib/listing-manager.mjs";
import {
  PLUS_10_FLAG,
  planEbayPlus10Over20,
} from "../netlify/lib/ebay-plus-10-over-20.mjs";

const APPLY = process.argv.includes("--apply");
const SKIP_EBAY = process.argv.includes("--skip-ebay");
const PACE_MS = 700;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function loadUnits(sb, storeId) {
  const out = [];
  let from = 0;
  const page = 1000;
  for (;;) {
    const { data, error } = await sb
      .from("units")
      .select("sku,title,ask_cents,msrp_cents,listed_on,listing_specs,state,condition")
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
  const skips = {
    already_bumped: 0,
    not_on_ebay: 0,
    at_or_under_20: 0,
    would_meet_or_exceed_retail: 0,
    other: 0,
  };

  for (const unit of units) {
    const plan = planEbayPlus10Over20(unit);
    if (plan.skip) {
      if (skips[plan.skip] != null) skips[plan.skip]++;
      else skips.other++;
      continue;
    }
    const specs =
      unit.listing_specs && typeof unit.listing_specs === "object" ? { ...unit.listing_specs } : {};
    specs[PLUS_10_FLAG] = !!1; // pragma: allowlist secret
    specs.ebay_plus_10_over_20_bumped_at = new Date().toISOString();
    specs.ebay_plus_10_over_20_from_cents = Math.round(Number(unit.ask_cents) || 0);
    specs.ebay_plus_10_over_20_add_cents = plan.add_cents;
    if (plan.retail_cents != null) specs.ebay_plus_10_over_20_retail_cents = plan.retail_cents;
    patches.push({
      sku: unit.sku,
      ask_cents: plan.next_ask_cents,
      listing_specs: specs,
      _meta: {
        oldAsk: Math.round(Number(unit.ask_cents) || 0),
        addCents: plan.add_cents,
        retail: plan.retail_cents,
        reason: plan.reason,
        title: unit.title,
        listed_on: unit.listed_on || [],
      },
    });
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        patches: patches.length,
        skips,
        under_retail: patches.filter((p) => p._meta.reason === "plus_10_under_retail").length,
        no_retail: patches.filter((p) => p._meta.reason === "plus_10_no_retail").length,
        sample: patches.slice(0, 20).map((p) => ({
          sku: p.sku,
          ask: `${(p._meta.oldAsk / 100).toFixed(2)}→${(p.ask_cents / 100).toFixed(2)}`,
          retail: p._meta.retail != null ? (p._meta.retail / 100).toFixed(2) : null,
          reason: p._meta.reason,
          title: String(p._meta.title || "").slice(0, 45),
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
    }
  }
  console.log({ floorOk, floorFail });

  if (SKIP_EBAY) {
    console.log("Skipped eBay sync.");
    return;
  }

  let ebayOk = 0;
  let ebayFail = 0;
  const ebayFails = [];
  for (const patch of patches) {
    if (!(patch._meta.listed_on || []).includes("ebay")) continue;
    const result = await patchEbayListing(storeId, {
      sku: patch.sku,
      priceCents: patch.ask_cents,
      syncFloorAsk: !!0, // pragma: allowlist secret — Floor ask already written
    });
    if (result?.ok) {
      ebayOk++;
      if (ebayOk % 25 === 0) console.log("ebay_progress", ebayOk);
    } else {
      ebayFail++;
      ebayFails.push({ sku: patch.sku, error: result?.error || result });
      console.error("ebay_fail", patch.sku, result?.error || result);
    }
    await sleep(PACE_MS);
  }
  console.log(JSON.stringify({ ebayOk, ebayFail, ebayFails: ebayFails.slice(0, 20) }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
