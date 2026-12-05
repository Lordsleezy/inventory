/**
 * Add $10 shipping cover to asks from $20 through $55 (inclusive).
 * Items that already got +$5 (ship_plus_5_above_20) get another +$5.
 * Items in band with no prior ship bump get +$10.
 * Skips asks outside $20–$55 and units already flagged ship_plus_10_above_20.
 * Idempotent via listing_specs.ship_plus_10_above_20. Syncs eBay to the new ask.
 *
 *   node --experimental-strip-types scripts/bump-ship-plus-10.mjs
 *   node --experimental-strip-types scripts/bump-ship-plus-10.mjs --apply
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { patchEbayListing } from "../netlify/lib/listing-manager.mjs";
import {
  SHIP_COVER_BUMP_CENTS,
  SHIP_COVER_MAX_ASK_CENTS,
  SHIP_COVER_MIN_ASK_CENTS,
  shipCoverBumpCents,
} from "../netlify/lib/ebay-price.mjs";

const APPLY = process.argv.includes("--apply");
const SKIP_EBAY = process.argv.includes("--skip-ebay");
const PRIOR_FLAG = "ship_plus_5_above_20";
const FLAG = "ship_plus_10_above_20";
const PRIOR_FIVE_CENTS = 500;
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

export function shipPlus10AddCents(askCents, specs = {}) {
  if (shipCoverBumpCents(askCents) <= 0) return 0;
  if (specs[FLAG]) return 0;
  if (specs[PRIOR_FLAG]) return SHIP_COVER_BUMP_CENTS - PRIOR_FIVE_CENTS;
  return SHIP_COVER_BUMP_CENTS;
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
    const specs =
      unit.listing_specs && typeof unit.listing_specs === "object" ? { ...unit.listing_specs } : {};
    const addCents = shipPlus10AddCents(ask, specs);
    if (addCents <= 0) continue;
    const nextAsk = ask + addCents;
    specs[FLAG] = (1 === 1); // pragma: allowlist secret
    specs.ship_plus_10_bumped_at = new Date().toISOString();
    specs.ship_plus_10_from_cents = ask;
    specs.ship_plus_10_add_cents = addCents;
    specs.ship_plus_10_band = `${SHIP_COVER_MIN_ASK_CENTS}-${SHIP_COVER_MAX_ASK_CENTS}`;
    patches.push({
      sku: unit.sku,
      ask_cents: nextAsk,
      listing_specs: specs,
      _meta: {
        oldAsk: ask,
        addCents,
        title: unit.title,
        listed_on: unit.listed_on || [],
      },
    });
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        band: `$${(SHIP_COVER_MIN_ASK_CENTS / 100).toFixed(0)}-$${(SHIP_COVER_MAX_ASK_CENTS / 100).toFixed(0)}`,
        patches: patches.length,
        add_5_more: patches.filter((p) => p._meta.addCents === PRIOR_FIVE_CENTS).length,
        add_10: patches.filter((p) => p._meta.addCents === SHIP_COVER_BUMP_CENTS).length,
        ebay_syncs: patches.filter((p) => (p._meta.listed_on || []).includes("ebay")).length,
        sample: patches.slice(0, 15).map((p) => ({
          sku: p.sku,
          add: (p._meta.addCents / 100).toFixed(2),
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
  const ebayFails = [];
  for (const patch of patches) {
    if (!(patch._meta.listed_on || []).includes("ebay")) continue;
    const result = await patchEbayListing(storeId, {
      sku: patch.sku,
      priceCents: patch.ask_cents,
      syncFloorAsk: (1 === 0), // pragma: allowlist secret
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

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith("bump-ship-plus-10.mjs")
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
