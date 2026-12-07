/**
 * Fix live eBay listing identity: real brand/model in title + aspects,
 * camera-first photos (drop mismatched stock), and ask tied to model retail.
 *
 *   node --experimental-strip-types scripts/ebay-listing-identity-fix.mjs
 *   node --experimental-strip-types scripts/ebay-listing-identity-fix.mjs --apply
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { patchEbayListing } from "../netlify/lib/listing-manager.mjs";
import { publicPhotoUrl } from "../netlify/lib/ebay-photos.mjs";
import {
  cameraFirstRows,
  listingIdentityTitle,
  ebayAspectsFromIdentity,
  cleanModelName,
} from "../netlify/lib/ebay-listing-identity.mjs";
import { roundUpEnding } from "../netlify/lib/ebay-price.mjs";

const APPLY = process.argv.includes("--apply");
const ENDING = 99;

/**
 * Curated from real camera / box photos (not wrong stock art).
 * ask = ~30% off retail open-box; used keeps ~65% of retail.
 */
export const IDENTITY_FIXES = {
  "12636": {
    brand: "JBL",
    model: "Tune 500",
    itemType: "On-Ear Headphones",
    color: "Black",
    conditionHint: "used",
    retail_cents: 2999,
    note: "Camera: fabric-band JBL on-ears in bag; stock was Quantum gaming headset",
    drop_stock: !!1,
  },
  "12665": {
    brand: "Soundcore",
    model: "Motion+",
    itemType: "Portable Bluetooth Speaker",
    color: "Black",
    conditionHint: "used",
    retail_cents: 9999,
    note: "Camera: soundcore + BASS/PartyCast ridges; was Unbranded with Marshall Willen stock",
    drop_stock: !!1,
  },
  "12666": {
    brand: "JBL",
    model: "Flip 6",
    itemType: "Portable Bluetooth Speaker",
    color: "Black",
    conditionHint: "used",
    // Street ~$85–$110 at Walmart/Best Buy — not JBL list $129.95.
    retail_cents: 9999,
    note: "Camera: small mesh JBL; stock was Pulse 5 / party light show",
    drop_stock: !!1,
  },
  "12669": {
    brand: "JBL",
    model: "Charge 5 Wi-Fi SE",
    itemType: "Portable Bluetooth Speaker",
    color: "Black",
    conditionHint: "used",
    // Brand-new street ~$100 (Amazon/eBay new ~$90–$115). JBL.com $249.95 is list, not street.
    retail_cents: 9999,
    note: "Box: CHARGE 5 Wi-Fi SE",
    drop_stock: !!0,
  },
  "12530": {
    brand: "JBL",
    model: "Charge 5 Wi-Fi",
    itemType: "Portable Bluetooth Speaker",
    color: "Black",
    conditionHint: "used",
    // Same street band as Charge 5 Wi-Fi SE — do not use $249 list / $179 manifest.
    retail_cents: 9999,
    note: "Box: CHARGE 5 Wi-Fi",
    drop_stock: !!0,
  },
  "12672": {
    brand: "Soundcore",
    model: "Boom 3i",
    itemType: "Portable Bluetooth Speaker",
    color: "Black",
    conditionHint: "used",
    retail_cents: 9999,
    note: "Box: Boom 3i; stock was Motion Boom Plus",
    drop_stock: !!1,
  },
  "12639": {
    brand: "Marshall",
    model: "Stockwell II",
    itemType: "Portable Bluetooth Speaker",
    color: "Black",
    conditionHint: "used",
    retail_cents: 19999,
    note: "Camera top plate reads STOCKWELL II; stock was Middleton",
    drop_stock: !!1,
  },
  "12517": {
    brand: "Soundcore",
    model: "Boom V2",
    itemType: "Portable Bluetooth Speaker",
    color: "Black",
    conditionHint: "used",
    retail_cents: 9999,
    note: "Box: Boom V2; eBay title was generic Portable Bluetooth Speaker",
    drop_stock: !!0,
  },
  "12487": {
    brand: "Soundcore",
    model: "Boom 3i",
    itemType: "Portable Bluetooth Speaker",
    color: "Black",
    conditionHint: "open",
    retail_cents: 9999,
    note: "Box: Boom 3i; aspects Model was title dump / Brand Anker",
    drop_stock: !!0,
  },
  "12536": {
    brand: "Soundcore",
    model: "Boom 3i",
    itemType: "Portable Bluetooth Speaker",
    color: "Blue",
    conditionHint: "open",
    retail_cents: 9999,
    note: "Model aspect was Boom 3i Not Use Not Use",
    drop_stock: !!0,
  },
};

export function dealAskCents(retailCents, conditionHint) {
  const retail = Math.round(Number(retailCents) || 0);
  const keep = /used/i.test(conditionHint || "") ? 0.65 : 0.7;
  return roundUpEnding(Math.round(retail * keep), ENDING);
}

async function photoUrlsCameraFirst(sb, storeId, sku, { dropStock = !!0 } = {}) {
  const { data, error } = await sb
    .from("photos")
    .select("path, source, sort_order, is_primary")
    .eq("store_id", storeId)
    .eq("sku", sku);
  if (error) throw error;
  let rows = data || [];
  if (dropStock && APPLY) {
    if (rows.some((r) => r.source === "stock")) {
      const { error: delErr } = await sb.from("photos").delete().eq("store_id", storeId).eq("sku", sku).eq("source", "stock");
      if (delErr) throw delErr;
      rows = rows.filter((r) => r.source !== "stock");
    }
  } else if (dropStock) {
    rows = rows.filter((r) => r.source !== "stock");
  }
  const ordered = cameraFirstRows(rows).filter((r) => r.path && !String(r.path).includes("/official-"));
  return ordered.slice(0, 12).map((r) => publicPhotoUrl(r.path));
}

async function main() {
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const storeId = stores[0].id;

  const skus = Object.keys(IDENTITY_FIXES);
  const { data: units, error } = await sb
    .from("units")
    .select("sku,title,brand,model,ask_cents,msrp_cents,condition,ebay_title,ebay_item_specifics,listing_specs,listed_on")
    .eq("store_id", storeId)
    .in("sku", skus);
  if (error) throw error;
  const { data: listings } = await sb
    .from("listings")
    .select("sku,listing_id,offer_id,ebay_account_id,status")
    .eq("store_id", storeId)
    .eq("channel", "ebay")
    .in("sku", skus);
  const L = Object.fromEntries((listings || []).map((r) => [r.sku, r]));

  const plans = [];
  for (const u of units || []) {
    const fix = IDENTITY_FIXES[u.sku];
    if (!fix) continue;
    const title = listingIdentityTitle(fix);
    const model = cleanModelName(fix.model, { brand: fix.brand, title }) || fix.model;
    const ask = dealAskCents(fix.retail_cents, fix.conditionHint);
    const baseAspects = ebayAspectsFromIdentity({
      brand: fix.brand,
      model,
      color: fix.color,
      type: /headphone/i.test(fix.itemType) ? "Headphones" : "Speaker",
    });
    // Keep required category aspects (Connectivity, etc.) from Floor/live listing.
    const prior = { ...(u.ebay_item_specifics || {}) };
    const li = L[u.sku];
    let liveAspects = {};
    if (li?.listing_id) {
      try {
        const { getListingDetail } = await import("../netlify/lib/listing-manager.mjs");
        const detail = await getListingDetail(storeId, {
          channel: "ebay",
          sku: u.sku,
          offerId: li.offer_id,
          accountId: li.ebay_account_id,
          productId: li.listing_id,
        });
        liveAspects = detail?.aspects || {};
      } catch {
        /* keep prior only */
      }
    }
    const merged = { ...liveAspects, ...Object.fromEntries(Object.entries(prior).map(([k, v]) => [k, Array.isArray(v) ? v : [v]])) };
    const aspects = {
      ...merged,
      ...baseAspects,
      Connectivity: baseAspects.Connectivity
        || merged.Connectivity
        || (/headphone/i.test(fix.itemType) && /tune 500|wired/i.test(`${fix.model} ${fix.itemType}`)
          ? ["Wired"]
          : ["Wireless"]),
    };
    // Normalize every aspect value to string[].
    for (const [k, v] of Object.entries(aspects)) {
      aspects[k] = Array.isArray(v) ? v.map(String) : [String(v)];
    }
    const imageUrls = await photoUrlsCameraFirst(sb, storeId, u.sku, { dropStock: fix.drop_stock });
    plans.push({
      sku: u.sku,
      old: {
        title: u.title,
        brand: u.brand,
        model: u.model,
        ask: u.ask_cents,
      },
      next: {
        title,
        ebay_title: title,
        brand: fix.brand,
        model,
        ask_cents: ask,
        msrp_cents: fix.retail_cents,
        ebay_item_specifics: Object.fromEntries(Object.entries(aspects).map(([k, v]) => [k, v[0]])),
      },
      aspects,
      imageUrls,
      listing: li || null,
      note: fix.note,
      drop_stock: fix.drop_stock,
    });
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        count: plans.length,
        sample: plans.map((p) => ({
          sku: p.sku,
          title: `${p.old.title} → ${p.next.title}`,
          ask: `${(p.old.ask / 100).toFixed(2)}→${(p.next.ask_cents / 100).toFixed(2)}`,
          brand: `${p.old.brand}→${p.next.brand}`,
          model: `${p.old.model}→${p.next.model}`,
          photos: p.imageUrls.length,
          drop_stock: p.drop_stock,
          note: p.note,
        })),
      },
      null,
      2,
    ),
  );

  if (!APPLY) {
    console.log("Re-run with --apply to write Floor + eBay.");
    return;
  }

  let floorOk = 0;
  let ebayOk = 0;
  const fails = [];
  for (const p of plans) {
    const { error: upErr } = await sb
      .from("units")
      .update({
        title: p.next.title,
        ebay_title: p.next.ebay_title,
        brand: p.next.brand,
        model: p.next.model,
        ask_cents: p.next.ask_cents,
        msrp_cents: p.next.msrp_cents,
        ebay_item_specifics: p.next.ebay_item_specifics,
        updated_at: new Date().toISOString(),
      })
      .eq("store_id", storeId)
      .eq("sku", p.sku);
    if (upErr) {
      fails.push({ sku: p.sku, stage: "floor", error: upErr.message });
      continue;
    }
    floorOk++;

    // drop_stock already applied inside photoUrlsCameraFirst when APPLY
    if (!p.listing?.listing_id) {
      fails.push({ sku: p.sku, stage: "ebay", error: "no_listing" });
      continue;
    }
    const result = await patchEbayListing(storeId, {
      sku: p.sku,
      itemId: p.listing.listing_id,
      offerId: p.listing.offer_id,
      accountId: p.listing.ebay_account_id,
      title: p.next.title,
      priceCents: p.next.ask_cents,
      aspects: p.aspects,
      imageUrls: p.imageUrls,
      syncFloorAsk: !!0,
    });
    if (result?.ok) ebayOk++;
    else fails.push({ sku: p.sku, stage: "ebay", error: result?.error || result });
    await new Promise((r) => setTimeout(r, 700));
  }
  console.log(JSON.stringify({ floorOk, ebayOk, fails }, null, 2));
}

if (
  import.meta.url === `file://${process.argv[1]}` ||
  process.argv[1]?.endsWith("ebay-listing-identity-fix.mjs")
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
