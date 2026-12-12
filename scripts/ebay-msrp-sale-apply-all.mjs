/**
 * Apply annotated sheet: MSRP list + fee-grossed markdown sale (+ Floor Cond / DNS).
 *
 *   node --experimental-strip-types scripts/ebay-msrp-sale-apply-all.mjs
 *   node --experimental-strip-types scripts/ebay-msrp-sale-apply-all.mjs --apply
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { serviceClient } from "../netlify/lib/server.mjs";
import { loadEbayAccount, ebayFetchAccount } from "../netlify/lib/ebay-accounts.mjs";
import {
  markdownAmountOffBodies,
  markdownWindow,
  planMsrpSaleRow,
} from "../netlify/lib/ebay-msrp-sale.mjs";
import {
  EBAY_MARKDOWN_BRICK_KEY,
  EBAY_MARKDOWN_RENEW_DAYS,
  ebayMarkdownBrickCopy,
} from "../apps/admin/src/opsBrick.ts";

const APPLY = process.argv.includes("--apply");
const PACE_MS = 220;
const OUT = path.join("ops", "ebay-msrp-sale-full");
mkdirSync(OUT, { recursive: !!1 });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function mapCond(hand) {
  const s = String(hand || "").trim().toLowerCase();
  if (!s) return null;
  if (/^new\b/.test(s) && !/open/.test(s)) return "New";
  if (/\bob\b|open\s*box/.test(s)) return "Open box";
  if (/excellent/.test(s)) return "Used - Excellent";
  if (/used/.test(s)) return "Used - Excellent";
  return null;
}

const listed = JSON.parse(readFileSync(path.join(OUT, "listed.json"), "utf8"));
const ann = JSON.parse(readFileSync(path.join(OUT, "sheet-annotations.json"), "utf8"));
const byListing = new Map(listed.rows.map((r) => [String(r.sku), r]));

// Policy: page “Change all to openbox” SKUs
const openBoxForce = new Set();
for (const p of ann.policies || []) {
  if (p && typeof p === "object" && /change all to openbox/i.test(String(p.text || ""))) {
    for (const sku of p.applies_skus || []) openBoxForce.add(String(sku));
  }
}

const sb = serviceClient();
const storeId = listed.storeId;
const account = await loadEbayAccount(storeId, { username: "ikonikdeals2026" });
if (String(account.username).toLowerCase() !== "ikonikdeals2026") {
  throw new Error(`expected ikonikdeals2026 got ${account.username}`);
}

async function offerPriceCents(sku, listingId) {
  try {
    const listedOffers = await ebayFetchAccount(
      account,
      "GET",
      `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}`,
    );
    const match =
      (listedOffers.offers || []).find((row) => String(row.listing?.listingId || "") === String(listingId)) ||
      (listedOffers.offers || []).find((row) => String(row.status || "").toUpperCase() === "PUBLISHED") ||
      (listedOffers.offers || [])[0];
    const dollars = Number(match?.pricingSummary?.price?.value || 0);
    if (dollars > 0) return Math.round(dollars * 100);
  } catch {}
  return null;
}

async function setListViaInventory(sku, listingId, listAmount) {
  const listedOffers = await ebayFetchAccount(
    account,
    "GET",
    `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}`,
  );
  const match =
    (listedOffers.offers || []).find((row) => String(row.listing?.listingId || "") === String(listingId)) ||
    (listedOffers.offers || []).find((row) => String(row.status || "").toUpperCase() === "PUBLISHED") ||
    (listedOffers.offers || [])[0];
  if (!match?.offerId) throw new Error(`no offer for ${sku}`);
  const full = await ebayFetchAccount(account, "GET", `/sell/inventory/v1/offer/${match.offerId}`);
  const body = { ...full };
  delete body.offerId;
  delete body.listing;
  delete body.status;
  delete body.href;
  body.pricingSummary = {
    ...(full.pricingSummary || {}),
    price: { value: String(listAmount), currency: "USD" },
  };
  await ebayFetchAccount(account, "PUT", `/sell/inventory/v1/offer/${match.offerId}`, body);
  return match.offerId;
}

async function promoImageUrl() {
  const sample = listed.rows[0]?.sku;
  if (!sample) return "https://i.ebayimg.com/images/g/default/s-l1600.jpg";
  try {
    const inv = await ebayFetchAccount(
      account,
      "GET",
      `/sell/inventory/v1/inventory_item/${encodeURIComponent(sample)}`,
    );
    const url = inv?.product?.imageUrls?.[0];
    if (url && /^https?:\/\//i.test(url)) return url;
  } catch {}
  return "https://i.ebayimg.com/images/g/default/s-l1600.jpg";
}

const plans = [];
const condUpdates = [];
const removes = [];

for (const row of ann.rows) {
  const live = byListing.get(row.sku);
  if (!live?.listingId) continue;

  let condHand = row.cond_handwritten;
  if (openBoxForce.has(row.sku)) condHand = condHand || "OB";
  const floorCond = mapCond(condHand);
  // Global: Used → Excellent when still used-ish and no explicit rewrite beyond excellent.
  const currentCond = String(live.condition || "");
  const forceExcellent =
    !floorCond &&
    /used|good|fair|excellent|pre-?owned/i.test(currentCond) &&
    !/^new\b/i.test(currentCond) &&
    !/open\s*box/i.test(currentCond);

  if (row.remove) {
    removes.push({ sku: row.sku, listingId: live.listingId, note: row.note });
  }
  if (floorCond || forceExcellent) {
    condUpdates.push({
      sku: row.sku,
      listingId: live.listingId,
      from: live.condition,
      to: floorCond || "Used - Excellent",
      source: floorCond ? "handwritten" : "global_used_excellent",
    });
  }

  if (row.remove) continue;
  if (row.ok_mark === "X") continue;
  if (!(row.new_price_cents > 0)) continue;

  let liveCents = live.ask_cents;
  if (APPLY) {
    liveCents = (await offerPriceCents(row.sku, live.listingId)) ?? live.ask_cents;
    await sleep(40);
  }
  const plan = planMsrpSaleRow({
    sku: row.sku,
    listingId: live.listingId,
    handwrittenCents: row.new_price_cents,
    retailCents: live.msrp_cents,
    msrpCents: live.msrp_cents,
    currentEbayCents: liveCents,
    conditionNote: condHand,
  });
  plans.push({ ...plan, title: live.title, floorCondition: live.condition, liveCents });
}

const okPlans = plans.filter((p) => p.ok);
const { startDate, endDate } = markdownWindow(new Date(), 45);
const imageUrl = await promoImageUrl();
const promoBodies = markdownAmountOffBodies({
  name: "Floor MSRP sheet sale",
  description: "MSRP list + annotated sale",
  rows: okPlans,
  startDate,
  endDate,
  promotionImageUrl: imageUrl,
});

const report = {
  at: new Date().toISOString(),
  apply: APPLY,
  storeId,
  account: account.username,
  counts: {
    sheet: ann.rows.length,
    listed: listed.rows.length,
    pricePlans: okPlans.length,
    pricePlanFailed: plans.length - okPlans.length,
    condUpdates: condUpdates.length,
    removes: removes.length,
    markdownPromos: promoBodies.length,
  },
  markdown: { startDate, endDate },
  plans: okPlans,
  planErrors: plans.filter((p) => !p.ok),
  condUpdates,
  removes,
  promoBodies: promoBodies.map((b) => ({
    ...b,
    promotionImageUrl: "[redacted-public-photo]",
  })),
  results: [],
};

console.log(JSON.stringify({ dryRun: !APPLY, ...report.counts }, null, 2));
writeFileSync(path.join(OUT, APPLY ? "apply-progress.json" : "dry-run-full.json"), JSON.stringify(report, null, 2));

if (!APPLY) {
  console.log(`Dry-run only. Re-run with --apply to push ${okPlans.length} prices.`);
  process.exit(0);
}

let ok = 0;
let fail = 0;

// 1) Floor condition + DNS removes
for (const c of condUpdates) {
  try {
    const { error } = await sb.from("units").update({ condition: c.to }).eq("store_id", storeId).eq("sku", c.sku);
    if (error) throw error;
    report.results.push({ step: "floor_condition", sku: c.sku, to: c.to, ok: !!1 });
    ok += 1;
  } catch (err) {
    report.results.push({
      step: "floor_condition",
      sku: c.sku,
      ok: !!0,
      error: err instanceof Error ? err.message : String(err),
    });
    fail += 1;
  }
}
for (const r of removes) {
  try {
    const { data: unit, error: loadErr } = await sb
      .from("units")
      .select("listing_specs, condition")
      .eq("store_id", storeId)
      .eq("sku", r.sku)
      .maybeSingle();
    if (loadErr) throw loadErr;
    const specs = { ...(unit?.listing_specs || {}), do_not_list: !!1 };
    const { error } = await sb
      .from("units")
      .update({ condition: "Defective", listing_specs: specs, show_on_website: !!0, is_stocked: !!0 })
      .eq("store_id", storeId)
      .eq("sku", r.sku);
    if (error) throw error;
    // End eBay listing if still live
    try {
      await ebayFetchAccount(account, "POST", `/sell/inventory/v1/offer/withdraw_by_sku?sku=${encodeURIComponent(r.sku)}&marketplace_id=EBAY_US`, {
        listingId: r.listingId,
      });
    } catch (endErr) {
      // best-effort end; Floor DNS still applied
      report.results.push({
        step: "ebay_end_remove",
        sku: r.sku,
        ok: !!0,
        error: endErr instanceof Error ? endErr.message : String(endErr),
      });
    }
    report.results.push({ step: "floor_remove_dns", sku: r.sku, ok: !!1 });
    ok += 1;
  } catch (err) {
    report.results.push({
      step: "floor_remove_dns",
      sku: r.sku,
      ok: !!0,
      error: err instanceof Error ? err.message : String(err),
    });
    fail += 1;
  }
}

// 2) List prices → MSRP
for (let i = 0; i < okPlans.length; i += 1) {
  const plan = okPlans[i];
  try {
    const offerId = await setListViaInventory(plan.sku, plan.listingId, plan.listAmount);
    report.results.push({
      step: "revise_list_price",
      sku: plan.sku,
      listingId: plan.listingId,
      listAmount: plan.listAmount,
      saleAmount: plan.saleAmount,
      offerId,
      ok: !!1,
    });
    ok += 1;
  } catch (err) {
    report.results.push({
      step: "revise_list_price",
      sku: plan.sku,
      listingId: plan.listingId,
      ok: !!0,
      error: err instanceof Error ? err.message : String(err),
    });
    fail += 1;
  }
  if ((i + 1) % 25 === 0 || i + 1 === okPlans.length) {
    console.log(JSON.stringify({ listProgress: i + 1, of: okPlans.length, ok, fail }));
    writeFileSync(path.join(OUT, "apply-progress.json"), JSON.stringify(report));
  }
  await sleep(PACE_MS);
}

// 3) Markdown promotions (cohorted by $ off)
for (let i = 0; i < promoBodies.length; i += 1) {
  const body = { ...promoBodies[i], promotionImageUrl: imageUrl };
  try {
    await ebayFetchAccount(account, "POST", "/sell/marketing/v1/item_price_markdown", body);
    report.results.push({
      step: "create_markdown",
      name: body.name,
      listings: body.selectedInventoryDiscounts?.[0]?.inventoryCriterion?.listingIds?.length || 0,
      amountOff: body.selectedInventoryDiscounts?.[0]?.discountBenefit?.amountOffItem?.value,
      ok: !!1,
    });
    ok += 1;
  } catch (err) {
    report.results.push({
      step: "create_markdown",
      name: body.name,
      ok: !!0,
      error: err instanceof Error ? err.message : String(err),
    });
    fail += 1;
  }
  await sleep(PACE_MS);
  if ((i + 1) % 10 === 0 || i + 1 === promoBodies.length) {
    console.log(JSON.stringify({ markdownProgress: i + 1, of: promoBodies.length, ok, fail }));
  }
}

// 4) Ops brick for end of window
try {
  const copy = ebayMarkdownBrickCopy(endDate);
  const payload = {
    title: copy.title,
    body: copy.body,
    due_at: endDate,
    renew_days: EBAY_MARKDOWN_RENEW_DAYS,
    ack_cycle: null,
    acked_at: null,
  };
  const { error: brickErr } = await sb.rpc("portal_schedule_ops_brick", {
    p_key: EBAY_MARKDOWN_BRICK_KEY,
    p_title: copy.title,
    p_body: copy.body,
    p_due_at: endDate,
    p_renew_days: EBAY_MARKDOWN_RENEW_DAYS,
  });
  if (brickErr) {
    const { error: upsertErr } = await sb.from("store_settings").upsert({
      store_id: storeId,
      key: `ops_brick:${EBAY_MARKDOWN_BRICK_KEY}`,
      value: payload,
    });
    report.results.push({
      step: "schedule_ops_brick",
      ok: !upsertErr,
      via: "store_settings",
      error: brickErr.message,
      upsertError: upsertErr?.message || null,
      due_at: endDate,
    });
  } else {
    report.results.push({ step: "schedule_ops_brick", ok: !!1, via: "rpc", due_at: endDate });
  }
} catch (err) {
  report.results.push({
    step: "schedule_ops_brick",
    ok: !!0,
    error: err instanceof Error ? err.message : String(err),
  });
}

report.summary = { ok, fail };
writeFileSync(path.join(OUT, "apply-full.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ done: !!1, ok, fail, pricePlans: okPlans.length, promos: promoBodies.length }));
process.exit(fail ? 1 : 0);
