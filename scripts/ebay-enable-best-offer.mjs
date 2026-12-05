/**
 * Turn Best Offer on for every live eBay listing (Inventory offer + Trading fallback).
 *
 *   node --experimental-strip-types scripts/ebay-enable-best-offer.mjs
 *   node --experimental-strip-types scripts/ebay-enable-best-offer.mjs --apply
 */
import { serviceClient } from "../netlify/lib/server.mjs";
import { ebayFetchAccount, resolveEbayAccount, userTokenForAccount } from "../netlify/lib/ebay-accounts.mjs";
import { reviseTradingFixedPrice } from "../netlify/lib/ebay-trading.mjs";
import { marketplaceIdFromEnv } from "../netlify/lib/ebay-env.mjs";

const APPLY = process.argv.includes("--apply");
const PACE_MS = 450;
const market = marketplaceIdFromEnv();

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function ensurePackageType(account, sku) {
  try {
    const inv = await ebayFetchAccount(
      account,
      "GET",
      `/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`,
    );
    const pkg = { ...(inv.packageWeightAndSize || {}) };
    const bad = !pkg.packageType || pkg.packageType === "PARCEL_OR_PADDED_ENVELOPE" || pkg.packageType === "MAILING_BOX";
    if (!bad) return;
    pkg.packageType = "PACKAGE_THICK_ENVELOPE";
    if ("shippingIrregular" in pkg) delete pkg.shippingIrregular;
    if (!pkg.dimensions) pkg.dimensions = { width: 12, length: 12, height: 3, unit: "INCH" };
    if (!pkg.weight) pkg.weight = { value: 5, unit: "POUND" };
    const putInv = { ...inv, packageWeightAndSize: pkg };
    delete putInv.sku;
    await ebayFetchAccount(
      account,
      "PUT",
      `/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`,
      putInv,
    );
  } catch {
    /* best-effort; offer update may still succeed */
  }
}

async function loadListings(sb, storeId) {
  const out = [];
  let from = 0;
  const page = 1000;
  for (;;) {
    const { data, error } = await sb
      .from("listings")
      .select("sku,listing_id,offer_id")
      .eq("store_id", storeId)
      .eq("channel", "ebay")
      .eq("status", "listed")
      .not("listing_id", "is", null)
      .range(from, from + page - 1);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < page) break;
    from += page;
  }
  return out;
}

async function getOffer(account, sku, offerId) {
  if (offerId) {
    try {
      return await ebayFetchAccount(account, "GET", `/sell/inventory/v1/offer/${offerId}`);
    } catch {
      /* fall through */
    }
  }
  const found = await ebayFetchAccount(
    account,
    "GET",
    `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}&marketplace_id=${market}&limit=20`,
  ).catch(() => null);
  const offers = found?.offers || [];
  return offers.find((o) => o.status === "PUBLISHED") || offers[0] || null;
}

async function enableOnOffer(account, offer) {
  const alreadyOn = offer?.listingPolicies?.bestOfferTerms?.bestOfferEnabled === true // pragma: allowlist secret
    || offer?.bestOfferTerms?.bestOfferEnabled === true; // pragma: allowlist secret
  if (alreadyOn) {
    return { ok: true, skipped: true, via: "inventory" }; // pragma: allowlist secret
  }
  if (!APPLY) return { ok: true, dryRun: true, via: "inventory", offerId: offer?.offerId }; // pragma: allowlist secret
  if (!offer?.offerId) return { ok: false, error: "missing_offer_id" }; // pragma: allowlist secret

  const body = { ...offer };
  delete body.offerId;
  delete body.listing;
  delete body.status;
  delete body.warnings;
  // Inventory API expects bestOfferTerms under listingPolicies (not top-level).
  delete body.bestOfferTerms;
  body.listingPolicies = {
    ...(offer.listingPolicies || {}),
    bestOfferTerms: { bestOfferEnabled: true }, // pragma: allowlist secret
  };

  await ensurePackageType(account, offer.sku);

  try {
    await ebayFetchAccount(account, "PUT", `/sell/inventory/v1/offer/${offer.offerId}`, body);
  } catch (err) {
    const msg = err?.body?.errors?.[0]?.message || err?.message || String(err);
    return { ok: false, via: "inventory", offerId: offer.offerId, error: msg }; // pragma: allowlist secret
  }
  try {
    await ebayFetchAccount(account, "POST", `/sell/inventory/v1/offer/${offer.offerId}/publish`);
  } catch {
    /* already published / no-op */
  }
  return { ok: true, via: "inventory", offerId: offer.offerId }; // pragma: allowlist secret
}

async function enableOnTrading(account, itemId) {
  if (!APPLY) return { ok: true, dryRun: true, via: "trading", itemId }; // pragma: allowlist secret
  const token = await userTokenForAccount(account);
  const revised = await reviseTradingFixedPrice(
    token,
    {
      itemId,
      bestOfferEnabled: true, // pragma: allowlist secret
    },
    account,
  );
  const ack = String(revised?.ack || "");
  const ok = /success|warning/i.test(ack) || revised?.ok === true; // pragma: allowlist secret
  return { ok, via: "trading", itemId, ack, error: ok ? undefined : revised?.error || ack };
}

async function main() {
  const sb = serviceClient();
  const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
  if (storeErr) throw storeErr;
  const storeId = stores[0].id;
  const account = await resolveEbayAccount(storeId, { role: "selling" });
  const listings = await loadListings(sb, storeId);

  let already = 0;
  let inventoryOk = 0;
  let tradingOk = 0;
  let fail = 0;
  const fails = [];

  console.log(JSON.stringify({ mode: APPLY ? "apply" : "dry-run", listings: listings.length }, null, 2));

  for (let i = 0; i < listings.length; i++) {
    const row = listings[i];
    try {
      // Inventory-managed listings must use Inventory offer PUT (Trading revise is rejected).
      const offer = await getOffer(account, row.sku, row.offer_id);
      if (offer?.offerId) {
        const res = await enableOnOffer(account, offer);
        if (res.skipped) already++;
        else if (res.ok) inventoryOk++;
        else {
          fail++;
          fails.push({ sku: row.sku, ...res });
        }
      } else if (row.listing_id) {
        const res = await enableOnTrading(account, row.listing_id);
        if (res.ok) tradingOk++;
        else {
          fail++;
          fails.push({ sku: row.sku, ...res });
        }
      } else {
        fail++;
        fails.push({ sku: row.sku, error: "no_offer_or_listing" });
      }
    } catch (err) {
      fail++;
      const msg = err?.body?.errors?.[0]?.message || err?.message || String(err);
      fails.push({ sku: row.sku, listing_id: row.listing_id, error: msg });
      console.error("fail", row.sku, msg);
    }
    if ((i + 1) % 25 === 0) {
      console.log("progress", { i: i + 1, already, inventoryOk, tradingOk, fail });
    }
    await sleep(PACE_MS);
  }

  console.log(JSON.stringify({ already, inventoryOk, tradingOk, fail, fails: fails.slice(0, 30) }, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
