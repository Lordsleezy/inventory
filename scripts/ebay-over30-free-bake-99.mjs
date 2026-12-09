/**
 * Live sweep (ikonikdeals2026):
 * - Ask >= $30 → free shipping + bake label/buffer into ask, .99 ending
 * - Ask < $30 → calculated / buyer-pays (no free)
 * - Every published ask ends in .99
 *
 *   node --experimental-strip-types scripts/ebay-over30-free-bake-99.mjs
 *   node --experimental-strip-types scripts/ebay-over30-free-bake-99.mjs --apply
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { serviceClient } from "../netlify/lib/server.mjs";
import { loadEbayAccount, ebayFetchAccount, userTokenForAccount } from "../netlify/lib/ebay-accounts.mjs";
import { marketplaceIdFromEnv } from "../netlify/lib/ebay-env.mjs";
import {
  ebayPriceCents,
  fallbackLabelCents,
  MIN_FREE_SHIP_ASK_CENTS,
  roundUpEnding,
} from "../netlify/lib/ebay-price.mjs";
import { ensureFreeShippingPolicy } from "../netlify/lib/ebay-free-ship-bump.mjs";
import { reviseFixedPricePriceAndShipping } from "../netlify/lib/ebay-trading.mjs";

const APPLY = process.argv.includes("--apply");
const OUT = path.join("ops", "ebay-over30-free-bake-99");
mkdirSync(OUT, { recursive: Boolean(1) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CALC_POLICY_NAME = "OBI Calculated Shipping";
const FREE_IDS = new Set(["268001552017", "268794046017", "267799660017"]);

function policyIsFree(id, byId) {
  const fid = String(id || "");
  if (FREE_IDS.has(fid)) return Boolean(1);
  const p = byId.get(fid);
  if (!p) return Boolean(0);
  const opt = (p.shippingOptions || [])[0];
  const svc = (opt?.shippingServices || [])[0];
  if (svc?.freeShipping) return Boolean(1);
  if (Number(svc?.shippingCost?.value || 1) === 0 && String(opt?.costType || "") === "FLAT_RATE") return Boolean(1);
  return /free/i.test(String(p.name || ""));
}

function floorFromBuyerAsk(askCents, feePct, perOrderCents) {
  const ask = Math.max(0, Math.round(Number(askCents) || 0));
  const fee = Number(feePct) / 100;
  const per = Math.max(0, Math.round(Number(perOrderCents) || 0));
  if (!(fee >= 0 && fee < 1)) return ask;
  return Math.max(0, Math.round((ask - per) * (1 - fee)));
}

function slimOfferBody(existing, { priceDollars, fulfillmentPolicyId }) {
  const listingPolicies = {
    ...(existing.listingPolicies || {}),
    fulfillmentPolicyId,
  };
  return {
    sku: existing.sku,
    marketplaceId: existing.marketplaceId || marketplaceIdFromEnv(),
    format: existing.format || "FIXED_PRICE",
    availableQuantity: existing.availableQuantity ?? 1,
    categoryId: existing.categoryId,
    listingDescription: existing.listingDescription,
    listingPolicies,
    merchantLocationKey: existing.merchantLocationKey,
    listingDuration: existing.listingDuration || "GTC",
    pricingSummary: {
      price: { value: Number(priceDollars).toFixed(2), currency: "USD" },
    },
    ...(existing.storeCategoryNames ? { storeCategoryNames: existing.storeCategoryNames } : {}),
  };
}

const sb = serviceClient();
const { data: unitStore } = await sb.from("units").select("store_id").limit(1);
const storeId = unitStore[0].store_id;
const account = await loadEbayAccount(storeId, { username: "ikonikdeals2026" });
const token = await userTokenForAccount(account);
const market = marketplaceIdFromEnv();

const { data: settingRows } = await sb
  .from("store_settings")
  .select("key,value")
  .eq("store_id", storeId)
  .in("key", ["ebay_fee_pct", "ebay_per_order_cents", "ebay_shipping_buffer_cents", "ebay_price_ending"]);
const setting = Object.fromEntries((settingRows || []).map((row) => [row.key, row.value]));
const feePct = Number(setting.ebay_fee_pct ?? 13);
const perOrderCents = Number(setting.ebay_per_order_cents ?? 0);
const bufferCents = Number(setting.ebay_shipping_buffer_cents ?? 200);
const ending = Number(setting.ebay_price_ending ?? 99);

const free = await ensureFreeShippingPolicy(account);
const polJson = await ebayFetchAccount(account, "GET", `/sell/account/v1/fulfillment_policy?marketplace_id=${market}`);
const policies = polJson?.fulfillmentPolicies || [];
const byId = new Map(policies.map((p) => [String(p.fulfillmentPolicyId), p]));
const calc =
  policies.find((p) => String(p.name || "").trim() === CALC_POLICY_NAME) ||
  policies.find((p) => /calculated/i.test(String(p.name || "")) && !/free/i.test(String(p.name || "")));
const calcId = String(calc?.fulfillmentPolicyId || "267792814017");

const { data: listed } = await sb
  .from("listings")
  .select("sku, listing_id, offer_id, status")
  .eq("store_id", storeId)
  .eq("channel", "ebay")
  .eq("status", "listed");
const skus = (listed || []).map((r) => String(r.sku));
const { data: units } = await sb
  .from("units")
  .select("sku, ask_cents, package_length_in, package_width_in, package_height_in, package_weight_lb")
  .eq("store_id", storeId)
  .in("sku", skus);
const { data: drafts } = await sb
  .from("ebay_drafts")
  .select("sku, price_cents, label_cents, shipping_mode, shipping_buffer_cents")
  .eq("store_id", storeId)
  .in("sku", skus);
const unitBy = new Map((units || []).map((u) => [String(u.sku), u]));
const draftBy = new Map((drafts || []).map((d) => [String(d.sku), d]));

const plan = [];
for (const row of listed || []) {
  const sku = String(row.sku);
  const offerId = row.offer_id;
  if (!offerId) continue;
  let offer;
  try {
    offer = await ebayFetchAccount(account, "GET", `/sell/inventory/v1/offer/${offerId}`);
  } catch (err) {
    plan.push({ sku, listingId: row.listing_id, ok: 0, error: String(err?.message || err).slice(0, 180) });
    await sleep(40);
    continue;
  }
  const liveCents = Math.round(Number(offer?.pricingSummary?.price?.value || 0) * 100);
  if (!(liveCents > 0)) {
    await sleep(40);
    continue;
  }
  const fid = String(offer?.listingPolicies?.fulfillmentPolicyId || "");
  const isFree = policyIsFree(fid, byId);
  const unit = unitBy.get(sku) || {};
  const draft = draftBy.get(sku) || {};
  const labelCents =
    Number(draft.label_cents) > 0
      ? Math.round(Number(draft.label_cents))
      : fallbackLabelCents({
          length_in: unit.package_length_in,
          width_in: unit.package_width_in,
          height_in: unit.package_height_in,
          weight_lb: unit.package_weight_lb,
        });
  const wantFree = liveCents >= MIN_FREE_SHIP_ASK_CENTS;
  let nextCents = liveCents;
  let nextFree = isFree;
  let action = "keep";

  if (wantFree) {
    nextFree = Boolean(1);
    if (!isFree) {
      const floor = floorFromBuyerAsk(liveCents, feePct, perOrderCents);
      nextCents = ebayPriceCents({
        floorCents: floor,
        labelCents,
        bufferCents: Number(draft.shipping_buffer_cents ?? bufferCents),
        mode: "free",
        feePct,
        perOrderCents,
        ending,
      });
      action = "bake_free";
    } else if (liveCents % 100 !== ending) {
      nextCents = roundUpEnding(liveCents, ending);
      action = "round_99";
    }
  } else {
    nextFree = Boolean(0);
    if (isFree) {
      // Drop free under $30; keep ask but .99
      nextCents = roundUpEnding(liveCents, ending);
      action = "to_calculated";
    } else if (liveCents % 100 !== ending) {
      nextCents = roundUpEnding(liveCents, ending);
      action = "round_99";
    }
  }

  if (nextCents === liveCents && nextFree === isFree) {
    await sleep(40);
    continue;
  }

  plan.push({
    sku,
    listingId: String(row.listing_id || "").replace(/\D/g, ""),
    offerId: String(offerId),
    fromCents: liveCents,
    toCents: nextCents,
    fromFree: isFree ? 1 : 0,
    toFree: nextFree ? 1 : 0,
    labelCents,
    action,
    fulfillmentPolicyId: nextFree ? free.fulfillmentPolicyId : calcId,
  });
  await sleep(40);
}

writeFileSync(path.join(OUT, "plan.json"), JSON.stringify({ at: new Date().toISOString(), apply: APPLY ? 1 : 0, n: plan.length, plan }, null, 2) + "\n");
console.log(JSON.stringify({ phase: "plan", n: plan.length, apply: APPLY ? 1 : 0, sample: plan.slice(0, 8) }, null, 2));

if (!APPLY) {
  console.log("Dry-run. Pass --apply to update live offers.");
  process.exit(0);
}

const results = [];
let ok = 0;
let fail = 0;
for (let i = 0; i < plan.length; i += 1) {
  const row = plan[i];
  try {
    const full = await ebayFetchAccount(account, "GET", `/sell/inventory/v1/offer/${row.offerId}`);
    const body = slimOfferBody(full, {
      priceDollars: row.toCents / 100,
      fulfillmentPolicyId: row.fulfillmentPolicyId,
    });
    try {
      await ebayFetchAccount(account, "PUT", `/sell/inventory/v1/offer/${row.offerId}`, body);
    } catch (putErr) {
      // Duplicate-title Inventory PUTs often reject; try bulk price, then Trading.
      try {
        await ebayFetchAccount(account, "POST", `/sell/inventory/v1/bulk_update_price_quantity`, {
          requests: [
            {
              sku: row.sku,
              shipToLocationAvailability: { quantity: full.availableQuantity ?? 1 },
              offers: [
                {
                  offerId: row.offerId,
                  availableQuantity: full.availableQuantity ?? 1,
                  price: { value: (row.toCents / 100).toFixed(2), currency: "USD" },
                },
              ],
            },
          ],
        });
      } catch {
        /* Trading below */
      }
      if (!row.listingId) throw putErr;
      await reviseFixedPricePriceAndShipping(
        token,
        {
          itemId: row.listingId,
          price: row.toCents / 100,
          fulfillmentPolicyId: row.fulfillmentPolicyId,
          paymentPolicyId: full?.listingPolicies?.paymentPolicyId,
          returnPolicyId: full?.listingPolicies?.returnPolicyId,
        },
        account,
      );
    }
    await sb
      .from("units")
      .update({ ask_cents: row.toCents })
      .eq("store_id", storeId)
      .eq("sku", row.sku);
    await sb
      .from("ebay_drafts")
      .update({
        price_cents: row.toCents,
        shipping_mode: row.toFree ? "free" : "calculated",
        label_cents: row.labelCents,
        updated_at: new Date().toISOString(),
      })
      .eq("store_id", storeId)
      .eq("sku", row.sku);
    results.push({ ...row, ok: 1 });
    ok += 1;
  } catch (err) {
    results.push({ ...row, ok: 0, error: String(err?.message || err).slice(0, 300) });
    fail += 1;
  }
  if ((i + 1) % 10 === 0 || i + 1 === plan.length) {
    console.log(JSON.stringify({ phase: "apply", progress: i + 1, of: plan.length, ok, fail }));
  }
  await sleep(220);
}

writeFileSync(
  path.join(OUT, "apply.json"),
  JSON.stringify({ at: new Date().toISOString(), ok, fail, results }, null, 2) + "\n",
);
console.log(JSON.stringify({ phase: "done", ok, fail }, null, 2));
