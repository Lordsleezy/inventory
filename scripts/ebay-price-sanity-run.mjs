/**
 * Audit ALL live eBay asks against cross-checked brand-new retail.
 * Brand-new = cheapest validated big-box (Walmart/Target/Amazon/…) with
 * Nest-style outlier guards; free-ship ask ≈ 30% under that (70% of retail).
 * Ship cover (~$10 / $15 / $20) still sets the profitable floor.
 *
 *   node --experimental-strip-types scripts/ebay-price-sanity-run.mjs
 *   node --experimental-strip-types scripts/ebay-price-sanity-run.mjs --apply
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { patchEbayListing } from "../netlify/lib/listing-manager.mjs";
import { parseListingSpecs } from "../netlify/lib/listing-copy.mjs";
import { productKey } from "../netlify/lib/video-scan.mjs";
import {
import { sheetSkuSet, shouldSkipSheetLockedSku } from "../netlify/lib/sheet-price-lock.mjs";
  planPriceSanity,
  skipCollectible,
  cheapestBigBoxCents,
  resolveBrandNewRetail,
  FLAG,
} from "./ebay-price-sanity.mjs";

const APPLY = process.argv.includes("--apply");
const SKIP_EBAY = process.argv.includes("--skip-ebay");
const PACE_MS = 700;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function gtin14(upc) {
  const digits = String(upc || "").replace(/\D/g, "");
  if (!/^\d{8,14}$/.test(digits)) return null;
  return digits.padStart(14, "0");
}

function positiveCents(n) {
  const v = Math.round(Number(n) || 0);
  return v >= 300 ? v : null;
}

/** Offers + cheapest big-box from a upc_lookup_cache row. */
export function offersFromUpcRow(row) {
  if (!row) return { offers: [], amazon_cents: null, big_box_cents: null };
  const amazon = row.amazon || row.payload?.amazon || {};
  const upcitemdb = row.upcitemdb || row.payload?.upcitemdb || {};
  const offers = [
    ...(Array.isArray(upcitemdb.offers) ? upcitemdb.offers : []),
    ...(amazon.price_cents
      ? [{ merchant: "Amazon", price_cents: amazon.price_cents, url: "https://www.amazon.com/" }]
      : []),
  ];
  return {
    offers,
    amazon_cents: positiveCents(amazon.price_cents),
    big_box_cents: cheapestBigBoxCents(offers) || positiveCents(upcitemdb.price_cents) || positiveCents(amazon.price_cents),
  };
}

/** @deprecated */
export function bigBoxFromUpcRow(row) {
  return offersFromUpcRow(row).big_box_cents;
}

async function loadUpcRowsByGtin(sb, gtins) {
  const out = new Map();
  const unique = [...new Set(gtins.filter(Boolean))];
  for (let i = 0; i < unique.length; i += 100) {
    const slice = unique.slice(i, i + 100);
    const { data, error } = await sb
      .from("upc_lookup_cache")
      .select("gtin14,amazon,upcitemdb,payload")
      .in("gtin14", slice);
    if (error) throw error;
    for (const row of data || []) out.set(row.gtin14, row);
  }
  return out;
}

async function loadVideoRetailByKey(sb, storeId, units) {
  const keys = [...new Set(units.map((u) => productKey({ brand: u.brand, title: u.title, model: u.model })).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < keys.length; i += 100) {
    const slice = keys.slice(i, i + 100);
    const { data, error } = await sb
      .from("video_scan_product_cache")
      .select("product_key,lookup")
      .eq("store_id", storeId)
      .in("product_key", slice);
    if (error) throw error;
    for (const row of data || []) {
      const prices = [
        ...(Array.isArray(row.lookup?.retail_prices) ? row.lookup.retail_prices : []),
        ...(Array.isArray(row.lookup?.market?.prices) ? row.lookup.market.prices : []),
      ];
      if (prices.length) out.set(row.product_key, prices);
    }
  }
  return out;
}

async function loadLive(sb, storeId) {
  const listings = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb
      .from("listings")
      .select("sku,listing_id,offer_id")
      .eq("store_id", storeId)
      .eq("channel", "ebay")
      .eq("status", "listed")
      .not("listing_id", "is", null)
      .range(from, from + 999);
    if (error) throw error;
    listings.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  const bySku = Object.fromEntries(listings.map((l) => [l.sku, l]));
  const skus = listings.map((l) => l.sku);
  const units = [];
  for (let i = 0; i < skus.length; i += 200) {
    const slice = skus.slice(i, i + 200);
    const { data, error } = await sb
      .from("units")
      .select(
        "sku,title,brand,model,condition,ask_cents,msrp_cents,is_collectible,category,internal_category,listing_specs,package_length_in,package_width_in,package_height_in,package_weight_lb,upc",
      )
      .eq("store_id", storeId)
      .in("sku", slice);
    if (error) throw error;
    units.push(...(data || []));
  }
  return units.map((u) => ({ ...u, listing_id: bySku[u.sku]?.listing_id, offer_id: bySku[u.sku]?.offer_id }));
}

function titleKey(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .slice(0, 8)
    .join(" ");
}

/** Max MSRP from other units with the same title key (Kidde siblings). */
export function siblingRetailByTitle(units, extraRows = []) {
  const by = new Map(); // titleKey -> { sku, msrp_cents }[]
  const add = (u) => {
    const k = titleKey(u?.title);
    if (!k) return;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push({ sku: u.sku, msrp_cents: Math.round(Number(u.msrp_cents) || 0) });
  };
  for (const u of units || []) add(u);
  for (const u of extraRows || []) add(u);
  const out = new Map(); // sku -> { sibling_msrp_cents }
  for (const u of units || []) {
    const k = titleKey(u.title);
    const rows = by.get(k) || [];
    const others = rows.filter((r) => r.sku !== u.sku);
    const sibling_msrp_cents = Math.max(0, ...others.map((r) => r.msrp_cents));
    if (sibling_msrp_cents >= 300) out.set(u.sku, { sibling_msrp_cents });
  }
  return out;
}

/** Pull same-title MSRPs from the whole store (sold / unlisted siblings still count). */
async function loadSiblingMsrpRows(sb, storeId, liveUnits) {
  const keys = [...new Set((liveUnits || []).map((u) => titleKey(u.title)).filter(Boolean))];
  if (!keys.length) return [];
  // Fetch a wide title slice; filter to matching title keys in JS (ilike OR is awkward at scale).
  const brands = [...new Set((liveUnits || []).map((u) => String(u.brand || "").trim()).filter((b) => b.length >= 2))];
  const rows = [];
  for (const brand of brands.slice(0, 80)) {
    const { data, error } = await sb
      .from("units")
      .select("sku,title,msrp_cents")
      .eq("store_id", storeId)
      .ilike("brand", brand)
      .gt("msrp_cents", 299)
      .limit(500);
    if (error) throw error;
    rows.push(...(data || []));
  }
  const keySet = new Set(keys);
  return rows.filter((r) => keySet.has(titleKey(r.title)));
}

function hydrateUnit(unit, upcRows, videoByKey, siblingBySku) {
  const g = gtin14(unit.upc);
  const offers = [];
  if (g && upcRows.has(g)) {
    const parsed = offersFromUpcRow(upcRows.get(g));
    offers.push(...parsed.offers);
    unit.amazon_retail_cents = parsed.amazon_cents;
    unit.big_box_retail_cents = parsed.big_box_cents;
  }
  const key = productKey({ brand: unit.brand, title: unit.title, model: unit.model });
  if (key && videoByKey.has(key)) {
    offers.push(...videoByKey.get(key));
  }
  const sib = siblingBySku?.get(unit.sku);
  if (sib?.sibling_msrp_cents) unit.sibling_msrp_cents = sib.sibling_msrp_cents;
  unit.retail_offers = offers;
  return resolveBrandNewRetail(unit);
}

async function main() {
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const storeId = stores[0].id;
  const units = await loadLive(sb, storeId);

  const upcRows = await loadUpcRowsByGtin(sb, units.map((u) => gtin14(u.upc)));
  const videoByKey = await loadVideoRetailByKey(sb, storeId, units);
  const siblingExtra = await loadSiblingMsrpRows(sb, storeId, units);
  const siblingBySku = siblingRetailByTitle(units, siblingExtra);

  const retailSources = {};
  let withRetail = 0;
  let rejectedLows = 0;
  for (const unit of units) {
    const resolved = hydrateUnit(unit, upcRows, videoByKey, siblingBySku);
    unit._retail = resolved;
    if (resolved.cents) {
      withRetail++;
      retailSources[resolved.source || "unknown"] = (retailSources[resolved.source || "unknown"] || 0) + 1;
    }
    if (resolved.rejected?.length) rejectedLows += resolved.rejected.length;
  }

  const patches = [];
  const lockedSkus = sheetSkuSet();
  const skipped = { collectible: 0, ok: 0, no_retail: 0, sheet_lock: 0 };
  for (const unit of units) {
    if (shouldSkipSheetLockedSku(unit.sku, { skuSet: lockedSkus })) {
      skipped.sheet_lock++;
      continue;
    }
    if (skipCollectible(unit)) {
      skipped.collectible++;
      continue;
    }
    const plan = planPriceSanity(unit);
    if (!plan) {
      if (!unit._retail?.cents && !unit.ask_cents) skipped.no_retail++;
      else skipped.ok++;
      continue;
    }
    const specs = parseListingSpecs(unit.listing_specs) || {};
    const bogusMsrp = (plan.retail_rejected || []).some((r) => /bogus_low_msrp/.test(r.reason || ""));
    patches.push({
      sku: unit.sku,
      ask_cents: plan.ask_cents,
      // Replace Floor MSRP when it was the bogus $14-style anchor that caused a disaster cut.
      msrp_cents:
        bogusMsrp && plan.retail_cents
          ? plan.retail_cents
          : unit.msrp_cents > 0
            ? unit.msrp_cents
            : plan.retail_cents || unit.msrp_cents,
      listing_specs: {
        ...specs,
        [FLAG]: !!1,
        ebay_price_sanity_at: new Date().toISOString(),
        ebay_price_sanity_from_cents: plan.old_ask_cents,
        ebay_price_sanity_retail_cents: plan.retail_cents,
        ebay_price_sanity_retail_source: plan.retail_source,
        ebay_price_sanity_reason: plan.reason,
        ebay_price_sanity_ship_cents: plan.ship_cents,
        ebay_price_sanity_profit_cents: plan.profit_cents,
        ebay_price_sanity_big_box_cents: unit.big_box_retail_cents || null,
      },
      _meta: {
        ...plan,
        title: unit.title,
        listing_id: unit.listing_id,
        big_box: unit.big_box_retail_cents || null,
      },
    });
  }

  const cuts = patches.filter((p) => p._meta.delta_cents < 0);
  const raises = patches.filter((p) => p._meta.delta_cents > 0);
  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        audited: units.length,
        live: units.length,
        upc_rows: upcRows.size,
        video_cache_hits: videoByKey.size,
        with_retail: withRetail,
        retail_sources: retailSources,
        rejected_low_candidates: rejectedLows,
        patches: patches.length,
        cuts: cuts.length,
        raises: raises.length,
        unchanged: skipped.ok + skipped.collectible,
        skipped,
        sample_cuts: cuts.slice(0, 20).map((p) => ({
          sku: p.sku,
          title: String(p._meta.title || "").slice(0, 48),
          ask: `${(p._meta.old_ask_cents / 100).toFixed(2)}→${(p.ask_cents / 100).toFixed(2)}`,
          retail: p._meta.retail_cents != null ? (p._meta.retail_cents / 100).toFixed(2) : null,
          src: p._meta.retail_source,
          reason: p._meta.reason,
          profit: (p._meta.profit_cents / 100).toFixed(2),
        })),
        sample_raises: raises.slice(0, 20).map((p) => ({
          sku: p.sku,
          title: String(p._meta.title || "").slice(0, 48),
          ask: `${(p._meta.old_ask_cents / 100).toFixed(2)}→${(p.ask_cents / 100).toFixed(2)}`,
          retail: p._meta.retail_cents != null ? (p._meta.retail_cents / 100).toFixed(2) : null,
          src: p._meta.retail_source,
          reason: p._meta.reason,
          profit: (p._meta.profit_cents / 100).toFixed(2),
        })),
      },
      null,
      2,
    ),
  );

  if (!APPLY) {
    console.log("Re-run with --apply to write Floor + eBay. Collectibles were skipped.");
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
    } else floorOk++;
  }
  console.log({ floorOk, floorFail });

  if (SKIP_EBAY) {
    console.log("Skipped eBay sync.");
    return;
  }

  let ebayOk = 0;
  let ebayFail = 0;
  const fails = [];
  for (const patch of patches) {
    const result = await patchEbayListing(storeId, {
      sku: patch.sku,
      itemId: patch._meta.listing_id,
      priceCents: patch.ask_cents,
      syncFloorAsk: !!0,
    });
    if (result?.ok) {
      ebayOk++;
      if (ebayOk % 25 === 0) console.log("ebay_progress", ebayOk);
    } else {
      ebayFail++;
      fails.push({ sku: patch.sku, error: result?.error || result });
      console.error("ebay_fail", patch.sku, result?.error || result);
    }
    await sleep(PACE_MS);
  }
  console.log(JSON.stringify({ ebayOk, ebayFail, fails: fails.slice(0, 20) }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
