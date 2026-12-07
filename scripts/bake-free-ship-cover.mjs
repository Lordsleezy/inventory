/**
 * Raise Floor (+ eBay) asks so free shipping covers max($5, label estimate)
 * for merchandise asks above $20. Keeps free shipping. Never cancels orders.
 *
 *   node --experimental-strip-types scripts/bake-free-ship-cover.mjs
 *   node --experimental-strip-types scripts/bake-free-ship-cover.mjs --apply
 *   node --experimental-strip-types scripts/bake-free-ship-cover.mjs --apply 12491
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { patchEbayListing } from "../netlify/lib/listing-manager.mjs";
import { parseListingSpecs } from "../netlify/lib/listing-copy.mjs";
import {
  fallbackLabelCents,
  freeShipAskCents,
  freeShipCoverCents,
  merchandiseAskCents,
} from "../netlify/lib/ebay-price.mjs";

const APPLY = process.argv.includes("--apply");
const SKIP_EBAY = process.argv.includes("--skip-ebay");
const ARG_SKUS = process.argv.slice(2).filter((s) => /^\d+$/.test(s));
const PACE_MS = 700;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function packageBox(unit) {
  return {
    length_in: Number(unit.package_length_in) || 0,
    width_in: Number(unit.package_width_in) || 0,
    height_in: Number(unit.package_height_in) || 0,
    weight_lb: Number(unit.package_weight_lb) || 0,
  };
}

async function loadUnits(sb, storeId) {
  const out = [];
  let from = 0;
  const page = 1000;
  for (;;) {
    let q = sb
      .from("units")
      .select(
        "sku,title,ask_cents,listed_on,listing_specs,state,condition,package_length_in,package_width_in,package_height_in,package_weight_lb,qty_on_hand",
      )
      .eq("store_id", storeId)
      .in("state", ["available", "reserved", "listed", "delisted"])
      .range(from, from + page - 1);
    if (ARG_SKUS.length) q = q.in("sku", ARG_SKUS);
    const { data, error } = await q;
    if (error) throw error;
    out.push(...(data || []));
    if (ARG_SKUS.length || !data || data.length < page) break;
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
  const skipped = [];
  for (const unit of units) {
    const specsRaw = parseListingSpecs(unit.listing_specs) || {};
    const merch = merchandiseAskCents(unit.ask_cents, specsRaw);
    if (!(merch > 2000)) {
      skipped.push({ sku: unit.sku, reason: "at_or_under_20" });
      continue;
    }
    const label = fallbackLabelCents(packageBox(unit));
    const cover = freeShipCoverCents(label);
    const target = freeShipAskCents(merch, label);
    const ask = Math.round(Number(unit.ask_cents) || 0);
    if (!(target > ask)) {
      skipped.push({ sku: unit.sku, reason: "already_covered", ask, target, cover, label });
      continue;
    }
    const specs = { ...specsRaw };
    specs.ship_plus_5_above_20 = true;
    specs.ship_plus_5_from_cents = merch;
    specs.free_ship_cover_baked = true;
    specs.free_ship_cover_cents = cover;
    specs.free_ship_cover_label_cents = label;
    specs.free_ship_cover_baked_at = new Date().toISOString();
    patches.push({
      sku: unit.sku,
      ask_cents: target,
      listing_specs: specs,
      _meta: {
        oldAsk: ask,
        merch,
        cover,
        label,
        title: unit.title,
        listed_on: unit.listed_on || [],
        qty_on_hand: unit.qty_on_hand,
      },
    });
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        skus: ARG_SKUS.length ? ARG_SKUS : "all",
        patches: patches.length,
        ebay_syncs: patches.filter((p) => (p._meta.listed_on || []).includes("ebay")).length,
        skipped: skipped.length,
        sample: patches.slice(0, 20).map((p) => ({
          sku: p.sku,
          ask: `${(p._meta.oldAsk / 100).toFixed(2)}→${(p.ask_cents / 100).toFixed(2)}`,
          cover: `$${(p._meta.cover / 100).toFixed(2)}`,
          label: p._meta.label != null ? `$${(p._meta.label / 100).toFixed(2)}` : null,
          title: String(p._meta.title || "").slice(0, 50),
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
    console.log("Skipped eBay sync (free shipping unchanged).");
    return;
  }

  let ebayOk = 0;
  let ebayFail = 0;
  for (const patch of patches) {
    if (!(patch._meta.listed_on || []).includes("ebay")) continue;
    // Price only — keeps existing free-shipping fulfillment policy.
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
  console.log({ ebayOk, ebayFail, note: "free shipping kept; no orders cancelled" });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
