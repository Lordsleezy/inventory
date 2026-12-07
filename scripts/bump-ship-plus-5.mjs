/**
 * Add $5 to Floor asks above $20 to cover free shipping.
 * Idempotent via listing_specs.ship_plus_5_above_20. Syncs eBay to the new ask.
 *
 *   node --experimental-strip-types scripts/bump-ship-plus-5.mjs
 *   node --experimental-strip-types scripts/bump-ship-plus-5.mjs --apply
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { patchEbayListing } from "../netlify/lib/listing-manager.mjs";

const APPLY = process.argv.includes("--apply");
const SKIP_EBAY = process.argv.includes("--skip-ebay");
const THRESHOLD_CENTS = 2000; // above $20
const BUMP_CENTS = 500;
const FLAG = "ship_plus_5_above_20";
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
      .select("sku,title,ask_cents,listed_on,listing_specs,state,condition")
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
    const ask = Math.round(Number(unit.ask_cents) || 0);
    if (!(ask > THRESHOLD_CENTS)) continue;
    const specs =
      unit.listing_specs && typeof unit.listing_specs === "object" ? { ...unit.listing_specs } : {};
    if (specs[FLAG]) continue; // already bumped
    const nextAsk = ask + BUMP_CENTS;
    specs[FLAG] = true;
    specs.ship_plus_5_bumped_at = new Date().toISOString();
    specs.ship_plus_5_from_cents = ask;
    patches.push({
      sku: unit.sku,
      ask_cents: nextAsk,
      listing_specs: specs,
      _meta: {
        oldAsk: ask,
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
        ebay_syncs: patches.filter((p) => (p._meta.listed_on || []).includes("ebay")).length,
        sample: patches.slice(0, 15).map((p) => ({
          sku: p.sku,
          ask: `${(p._meta.oldAsk / 100).toFixed(2)}→${(p.ask_cents / 100).toFixed(2)}`,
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
  for (const patch of patches) {
    if (!(patch._meta.listed_on || []).includes("ebay")) continue;
    const result = await patchEbayListing(storeId, {
      sku: patch.sku,
      priceCents: patch.ask_cents,
      syncFloorAsk: false,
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
  console.log({ ebayOk, ebayFail });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
