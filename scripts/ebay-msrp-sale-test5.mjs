/**
 * Test MSRP list + markdown sale on 5 live eBay listings (selling account).
 *
 * Default is dry-run. Pass --apply to revise StartPrice to MSRP and create
 * Marketing item_price_markdown promotions down to fee-grossed handwritten asks.
 *
 *   node --experimental-strip-types scripts/ebay-msrp-sale-test5.mjs
 *   node --experimental-strip-types scripts/ebay-msrp-sale-test5.mjs --apply
 */
import { mkdirSync, writeFileSync } from "node:fs";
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
const OUT_DIR = path.join("ops", "ebay-msrp-sale-test5");
mkdirSync(OUT_DIR, { recursive: Boolean(1) });

/** Five SKUs from the annotated sheet with clear New prices (+ Cond notes). */
const TARGETS = [
  { sku: "11490", handwrittenCents: 9999, conditionNote: "NEW" },
  { sku: "11491", handwrittenCents: 2999, conditionNote: "OB" },
  { sku: "11494", handwrittenCents: 2250, conditionNote: "OB" },
  { sku: "12152", handwrittenCents: 6999, conditionNote: null },
  { sku: "12153", handwrittenCents: 11999, conditionNote: null },
];

const sb = serviceClient();
const { data: stores, error: storeErr } = await sb.from("stores").select("id").limit(1);
if (storeErr) throw storeErr;
const storeId = stores?.[0]?.id;
if (!storeId) throw new Error("no store");

const account = await loadEbayAccount(storeId, { username: "ikonikdeals2026" });
if (String(account.username).toLowerCase() !== "ikonikdeals2026") {
  throw new Error(`expected ikonikdeals2026, got ${account.username}`);
}

const skus = TARGETS.map((t) => t.sku);
const { data: units, error: unitErr } = await sb
  .from("units")
  .select("sku, title, condition, msrp_cents, ask_cents")
  .eq("store_id", storeId)
  .in("sku", skus);
if (unitErr) throw unitErr;
const unitBySku = new Map((units || []).map((u) => [String(u.sku), u]));

const { data: listings, error: listErr } = await sb
  .from("listings")
  .select("sku, listing_id, channel, status")
  .eq("store_id", storeId)
  .eq("channel", "ebay")
  .in("sku", skus);
if (listErr) throw listErr;

function liveListing(sku) {
  const rows = (listings || []).filter((r) => String(r.sku) === sku);
  const active = rows.find((r) => /active|listed|published/i.test(String(r.status || ""))) || rows[0];
  return active || null;
}

async function currentEbayCentsFor(sku, listingId) {
  try {
    const listed = await ebayFetchAccount(account, "GET", `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}`);
    const match =
      (listed.offers || []).find((row) => String(row.listing?.listingId || "") === listingId) ||
      (listed.offers || []).find((row) => String(row.status || "").toUpperCase() === "PUBLISHED") ||
      (listed.offers || [])[0];
    const dollars = Number(match?.pricingSummary?.price?.value || match?.pricingSummary?.auctionStartPrice?.value || 0);
    if (dollars > 0) return Math.round(dollars * 100);
  } catch (err) {
    console.warn(`offer price ${sku}:`, err instanceof Error ? err.message : err);
  }
  return null;
}

const plans = [];
for (const target of TARGETS) {
  const unit = unitBySku.get(target.sku);
  const listing = liveListing(target.sku);
  const listingId = String(listing?.listing_id || "").replace(/\D/g, "");
  const liveCents = listingId ? await currentEbayCentsFor(target.sku, listingId) : null;
  // Pick MSRP: Floor msrp, else live eBay, else Floor ask (still "a" MSRP pick).
  const plan = planMsrpSaleRow({
    sku: target.sku,
    listingId,
    handwrittenCents: target.handwrittenCents,
    retailCents: unit?.msrp_cents,
    msrpCents: unit?.msrp_cents,
    currentEbayCents: liveCents ?? unit?.ask_cents,
    conditionNote: target.conditionNote,
  });
  plans.push({
    ...plan,
    title: unit?.title || null,
    floorCondition: unit?.condition || null,
    currentEbayCents: liveCents,
    floorAskCents: unit?.ask_cents ?? null,
    listingStatus: listing?.status || null,
  });
}

const okPlans = plans.filter((p) => p.ok);
const { startDate, endDate } = markdownWindow(new Date(), 45);
async function resolvePromoImage() {
  const sku = okPlans[0]?.sku;
  if (!sku) return "https://i.ebayimg.com/images/g/default/s-l1600.jpg";
  try {
    const inv = await ebayFetchAccount(account, "GET", `/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`);
    const url = inv?.product?.imageUrls?.[0];
    if (url && /^https?:\/\//i.test(url)) return url;
  } catch {}
  return "https://i.ebayimg.com/images/g/default/s-l1600.jpg";
}
const promoImageUrl = await resolvePromoImage();
const promoBodies = markdownAmountOffBodies({
  name: "Floor MSRP sale test5",
  description: "Test MSRP list + sale",
  rows: okPlans,
  startDate,
  endDate,
  promotionImageUrl: promoImageUrl,
});

const report = {
  at: new Date().toISOString(),
  apply: APPLY,
  storeId,
  account: account.username,
  markdown: { startDate, endDate },
  plans,
  promoBodies,
  results: [],
};

console.log(JSON.stringify({ dryRun: !APPLY, plans: okPlans.map((p) => ({
  sku: p.sku,
  listingId: p.listingId,
  list: p.listAmount,
  sale: p.saleAmount,
  off: p.amountOff,
  handwritten: (p.handwrittenCents / 100).toFixed(2),
  cond: p.conditionNote,
})), skipped: plans.filter((p) => !p.ok) }, null, 2));

if (!APPLY) {
  writeFileSync(path.join(OUT_DIR, "dry-run.json"), JSON.stringify(report, null, 2));
  console.log(`Wrote ${path.join(OUT_DIR, "dry-run.json")} — re-run with --apply to push.`);
  process.exit(0);
}

if (!okPlans.length) {
  writeFileSync(path.join(OUT_DIR, "apply.json"), JSON.stringify(report, null, 2));
  throw new Error("no applicable plans");
}

async function setListPriceViaInventory(sku, listingId, listAmount) {
  const listed = await ebayFetchAccount(account, "GET", `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}`);
  const match =
    (listed.offers || []).find((row) => String(row.listing?.listingId || "") === listingId) ||
    (listed.offers || []).find((row) => String(row.status || "").toUpperCase() === "PUBLISHED") ||
    (listed.offers || [])[0];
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
  return { offerId: match.offerId };
}

async function firstListingImageUrl(sku) {
  try {
    const inv = await ebayFetchAccount(account, "GET", `/sell/inventory/v1/inventory_item/${encodeURIComponent(sku)}`);
    const url = inv?.product?.imageUrls?.[0] || inv?.product?.imageUrls?.[0];
    if (url && /^https?:\/\//i.test(url)) return url;
  } catch {}
  return "https://i.ebayimg.com/images/g/default/s-l1600.jpg";
}

// 1) Set each listing price to MSRP (list / "was") via Inventory API.
for (const plan of okPlans) {
  try {
    const revised = await setListPriceViaInventory(plan.sku, plan.listingId, plan.listAmount);
    report.results.push({
      step: "revise_list_price",
      sku: plan.sku,
      listingId: plan.listingId,
      listAmount: plan.listAmount,
      offerId: revised.offerId,
      ok: Boolean(1),
    });
    console.log(`list ${plan.sku} → $${plan.listAmount} offer=${revised.offerId}`);
  } catch (err) {
    report.results.push({
      step: "revise_list_price",
      sku: plan.sku,
      listingId: plan.listingId,
      ok: Boolean(0),
      error: err instanceof Error ? err.message : String(err),
    });
    console.error(`list ${plan.sku} FAILED`, err instanceof Error ? err.message : err);
  }
}

// 2) Create markdown sale(s) so buyer pays saleAmount.
for (const body of promoBodies) {
  try {
    const created = await ebayFetchAccount(account, "POST", "/sell/marketing/v1/item_price_markdown", body);
    report.results.push({
      step: "create_markdown",
      body,
      created,
      ok: Boolean(1),
    });
    console.log("markdown created", created?.promotionId || created);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    report.results.push({
      step: "create_markdown",
      body,
      ok: Boolean(0),
      error: message,
    });
    console.error("markdown FAILED", message);
  }
}

// 3) Arm Floor ops brick for markdown end (ships with next release; RPC may 404 until then).
try {
  const copy = ebayMarkdownBrickCopy(endDate);
  const { error: brickErr } = await sb.rpc("portal_schedule_ops_brick", {
    p_key: EBAY_MARKDOWN_BRICK_KEY,
    p_title: copy.title,
    p_body: copy.body,
    p_due_at: endDate,
    p_renew_days: EBAY_MARKDOWN_RENEW_DAYS,
  });
  if (brickErr) {
    // Fallback: write store_settings directly so the reminder is ready when migration ships.
    const payload = {
      title: copy.title,
      body: copy.body,
      due_at: endDate,
      renew_days: EBAY_MARKDOWN_RENEW_DAYS,
      ack_cycle: null,
      acked_at: null,
    };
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
    report.results.push({ step: "schedule_ops_brick", ok: Boolean(1), via: "rpc", due_at: endDate });
  }
} catch (err) {
  report.results.push({
    step: "schedule_ops_brick",
    ok: Boolean(0),
    error: err instanceof Error ? err.message : String(err),
  });
}

writeFileSync(path.join(OUT_DIR, "apply.json"), JSON.stringify(report, null, 2));
console.log(`Wrote ${path.join(OUT_DIR, "apply.json")}`);
const failed = report.results.filter((r) => !r.ok);
process.exit(failed.length ? 1 : 0);
