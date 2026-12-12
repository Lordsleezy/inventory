/**
 * Apply sheet-exact prices after the dry audit:
 *   1) End blanket % markdowns that fight the sheet (35/25/45)
 *   2) For every sheet SKU with a target, Trading-verify buyer price
 *   3) On mismatch: strip from remaining markdowns + set list = exact target
 *   4) Floor DNS removes
 *
 *   node --experimental-strip-types scripts/ebay-sheet-exact-apply.mjs
 *   node --experimental-strip-types scripts/ebay-sheet-exact-apply.mjs --apply
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { serviceClient } from "../netlify/lib/server.mjs";
import {
  ebayFetchAccount,
  loadEbayAccount,
  userTokenForAccount,
} from "../netlify/lib/ebay-accounts.mjs";
import { askWithEbayFeePassedThrough, centsToEbayAmount } from "../netlify/lib/ebay-msrp-sale.mjs";
import { getTradingItem, reviseTradingFixedPrice } from "../netlify/lib/ebay-trading.mjs";

const APPLY = process.argv.includes("--apply");
const PACE_MS = 200;
const OUT = path.join("ops", "ebay-sheet-exact-audit");
mkdirSync(OUT, { recursive: Boolean(1) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CONFLICTING_PROMO_NAMES = [
  /^Floor 35 percent off$/i,
  /^Floor 25 percent off$/i,
  /^45% off ends/i,
];

function expectedBuyerCents(row) {
  if (row.remove || row.intent === "remove") return null;
  if (row.intent === "set_new" && row.new_price_cents > 0) {
    return askWithEbayFeePassedThrough(row.new_price_cents);
  }
  if (row.intent === "keep_live") return row.target_cents || row.sheet_live_cents || null;
  if (row.intent === "unmarked" && (row.target_cents || row.sheet_live_cents)) {
    return row.target_cents || row.sheet_live_cents;
  }
  return null;
}

function dollarsToCents(v) {
  const n = Number(v);
  if (!(n > 0)) return null;
  return Math.round(n * 100);
}

async function listAllPromotions(account) {
  const out = [];
  let offset = 0;
  for (;;) {
    const json = await ebayFetchAccount(
      account,
      "GET",
      `/sell/marketing/v1/promotion?marketplace_id=EBAY_US&limit=200&offset=${offset}`,
    );
    const rows = json?.promotions || [];
    out.push(...rows);
    if (rows.length < 200) break;
    offset += 200;
  }
  return out;
}

async function loadMarkdownDetail(account, promotionId) {
  return ebayFetchAccount(
    account,
    "GET",
    `/sell/marketing/v1/item_price_markdown/${encodeURIComponent(promotionId)}`,
  );
}

function listingIdsFromDetail(detail) {
  return (detail?.selectedInventoryDiscounts?.[0]?.inventoryCriterion?.listingIds || []).map(String);
}

async function endMarkdownNow(account, promotionId, detail) {
  const body = {
    name: detail.name,
    description: detail.description,
    marketplaceId: detail.marketplaceId || "EBAY_US",
    startDate: detail.startDate,
    endDate: new Date(Date.now() + 5_000).toISOString().replace(/\.\d{3}Z$/, "Z"),
    promotionStatus: "SCHEDULED",
    promotionImageUrl: detail.promotionImageUrl,
    blockPriceIncreaseInItemRevision: detail.blockPriceIncreaseInItemRevision,
    applyFreeShipping: detail.applyFreeShipping,
    autoSelectFutureInventory: detail.autoSelectFutureInventory,
    selectedInventoryDiscounts: detail.selectedInventoryDiscounts,
  };
  for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
  await ebayFetchAccount(
    account,
    "PUT",
    `/sell/marketing/v1/item_price_markdown/${encodeURIComponent(promotionId)}`,
    body,
  );
}

async function updateMarkdownListingIds(account, promotionId, detail, listingIds) {
  const discounts = structuredClone(detail.selectedInventoryDiscounts || []);
  if (!discounts[0]) throw new Error(`no discounts on ${promotionId}`);
  discounts[0].inventoryCriterion = {
    ...(discounts[0].inventoryCriterion || {}),
    inventoryCriterionType: "INVENTORY_BY_VALUE",
    listingIds: listingIds.map(String),
  };
  const body = {
    name: detail.name,
    description: detail.description,
    marketplaceId: detail.marketplaceId || "EBAY_US",
    startDate: detail.startDate,
    endDate: detail.endDate,
    promotionStatus: "SCHEDULED",
    promotionImageUrl: detail.promotionImageUrl,
    blockPriceIncreaseInItemRevision: detail.blockPriceIncreaseInItemRevision,
    applyFreeShipping: detail.applyFreeShipping,
    autoSelectFutureInventory: detail.autoSelectFutureInventory,
    selectedInventoryDiscounts: discounts,
  };
  for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
  await ebayFetchAccount(
    account,
    "PUT",
    `/sell/marketing/v1/item_price_markdown/${encodeURIComponent(promotionId)}`,
    body,
  );
}

async function setListViaInventory(account, sku, listingId, listAmount) {
  const listedOffers = await ebayFetchAccount(
    account,
    "GET",
    `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}`,
  );
  const match =
    (listedOffers.offers || []).find((row) => String(row.listing?.listingId || "") === String(listingId)) ||
    (listedOffers.offers || []).find((row) => String(row.status || "").toUpperCase() === "PUBLISHED") ||
    (listedOffers.offers || [])[0];
  if (!match?.offerId) {
    const err = new Error("no_inventory_offer");
    err.code = "no_inventory_offer";
    throw err;
  }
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
  return { via: "inventory", offerId: match.offerId };
}

async function setExactPrice(account, token, { sku, listingId, cents }) {
  const amount = centsToEbayAmount(cents);
  try {
    const via = await setListViaInventory(account, sku, listingId, amount);
    return { ...via, amount };
  } catch (err) {
    if (err?.code !== "no_inventory_offer" && err?.status !== 404) throw err;
    await reviseTradingFixedPrice(token, { itemId: listingId, price: Number(amount) }, account);
    return { via: "trading", amount };
  }
}

const truthPath = existsSync(path.join(OUT, "sheet-truth-v3.json"))
  ? path.join(OUT, "sheet-truth-v3.json")
  : existsSync(path.join(OUT, "sheet-truth-v2.json"))
    ? path.join(OUT, "sheet-truth-v2.json")
    : path.join(OUT, "sheet-truth-v1.json");
const truth = JSON.parse(readFileSync(truthPath, "utf8"));
const sheetRows = truth.rows || [];

const sb = serviceClient();
const { data: unitStore } = await sb.from("units").select("store_id").limit(1);
const storeId = unitStore?.[0]?.store_id;
if (!storeId) throw new Error("no store");
const account = await loadEbayAccount(storeId, { username: "ikonikdeals2026" });
const token = await userTokenForAccount(account);

const skus = sheetRows.map((r) => String(r.sku));
const listedRows = [];
for (let i = 0; i < skus.length; i += 200) {
  const chunk = skus.slice(i, i + 200);
  const { data, error } = await sb
    .from("listings")
    .select("sku, listing_id, status, offer_id")
    .eq("store_id", storeId)
    .eq("channel", "ebay")
    .in("sku", chunk);
  if (error) throw error;
  listedRows.push(...(data || []));
}
const liveBySku = new Map();
for (const row of listedRows) {
  const sku = String(row.sku);
  const cur = liveBySku.get(sku);
  const isLive = /^(listed|active|published)$/i.test(String(row.status || ""));
  if (!cur || (isLive && !/^(listed|active|published)$/i.test(String(cur.status || "")))) {
    liveBySku.set(sku, row);
  }
}

const results = [];
const promoEndResults = [];

// Index RUNNING markdowns for strip
const promos = await listAllPromotions(account);
const running = promos.filter((p) => String(p.promotionStatus || "").toUpperCase() === "RUNNING");
const conflicting = running.filter((p) => CONFLICTING_PROMO_NAMES.some((re) => re.test(String(p.name || ""))));
const markdownRunning = running.filter((p) => String(p.promotionType || "") === "MARKDOWN_SALE");

const promoDetails = {};
const listingToPromos = new Map();
for (const p of markdownRunning) {
  try {
    const detail = await loadMarkdownDetail(account, p.promotionId);
    promoDetails[p.promotionId] = detail;
    for (const lid of listingIdsFromDetail(detail)) {
      if (!listingToPromos.has(lid)) listingToPromos.set(lid, []);
      listingToPromos.get(lid).push(p.promotionId);
    }
  } catch (err) {
    results.push({
      step: "index_promo",
      promotionId: p.promotionId,
      ok: Boolean(0),
      error: err instanceof Error ? err.message : String(err),
    });
  }
  await sleep(40);
}

console.log(
  JSON.stringify(
    {
      phase: "indexed",
      running: running.length,
      conflicting: conflicting.map((p) => p.name),
      apply: APPLY,
    },
    null,
    2,
  ),
);

if (APPLY) {
  for (const p of conflicting) {
    try {
      const detail = promoDetails[p.promotionId] || (await loadMarkdownDetail(account, p.promotionId));
      await endMarkdownNow(account, p.promotionId, detail);
      promoEndResults.push({ name: p.name, promotionId: p.promotionId, ok: Boolean(1) });
      for (const lid of listingIdsFromDetail(detail)) {
        listingToPromos.set(
          lid,
          (listingToPromos.get(lid) || []).filter((id) => id !== p.promotionId),
        );
      }
    } catch (err) {
      promoEndResults.push({
        name: p.name,
        promotionId: p.promotionId,
        ok: Boolean(0),
        error: err instanceof Error ? err.message : String(err),
      });
    }
    await sleep(PACE_MS);
  }
  await sleep(3000);
}

console.log(JSON.stringify({ phase: "promos_ended", promoEndResults }, null, 2));

// Trading verify every targeted SKU
const targets = [];
for (const row of sheetRows) {
  const expected = expectedBuyerCents(row);
  const live = liveBySku.get(String(row.sku));
  const listingId = String(live?.listing_id || "").replace(/\D/g, "");
  if (!(expected > 0)) continue;
  if (!listingId || !/listed|active|published/i.test(String(live?.status || ""))) continue;
  targets.push({
    sku: String(row.sku),
    listingId,
    expected,
    intent: row.intent,
    handwrittenCents: row.new_price_cents || null,
  });
}

const verify = [];
const mismatches = [];
for (let i = 0; i < targets.length; i += 1) {
  const t = targets[i];
  try {
    const item = await getTradingItem(token, t.listingId);
    const buyer = dollarsToCents(item.price);
    const row = {
      ...t,
      tradingBuyerCents: buyer,
      title: item.title || null,
      ok: buyer === t.expected,
    };
    verify.push(row);
    if (!row.ok) mismatches.push(row);
  } catch (err) {
    const row = {
      ...t,
      ok: Boolean(0),
      error: err instanceof Error ? err.message : String(err),
    };
    verify.push(row);
    mismatches.push(row);
  }
  if ((i + 1) % 50 === 0 || i + 1 === targets.length) {
    console.log(
      JSON.stringify({
        phase: "trading_verify",
        progress: i + 1,
        of: targets.length,
        mismatches: mismatches.length,
      }),
    );
    writeFileSync(
      path.join(OUT, "apply-verify-progress.json"),
      JSON.stringify({ i: i + 1, mismatches: mismatches.length }),
    );
  }
  await sleep(120);
}

writeFileSync(
  path.join(OUT, APPLY ? "trading-verify-pre-fix.json" : "trading-verify-dry.json"),
  JSON.stringify(
    {
      at: new Date().toISOString(),
      apply: APPLY,
      targets: targets.length,
      matches: verify.filter((v) => v.ok).length,
      mismatches: mismatches.length,
      promoEndResults,
      mismatchRows: mismatches,
      verify,
    },
    null,
    2,
  ),
);

console.log(
  JSON.stringify(
    {
      phase: "verify_done",
      targets: targets.length,
      matches: verify.filter((v) => v.ok).length,
      mismatches: mismatches.length,
      sample: mismatches.slice(0, 8),
    },
    null,
    2,
  ),
);

if (!APPLY) {
  console.log("Dry-run only. Re-run with --apply to end promos and fix mismatches.");
  process.exit(0);
}

// Strip mismatched listings from remaining markdowns, then set exact list price
const removeFromPromo = new Map();
for (const m of mismatches) {
  for (const pid of listingToPromos.get(m.listingId) || []) {
    if (!removeFromPromo.has(pid)) removeFromPromo.set(pid, new Set());
    removeFromPromo.get(pid).add(String(m.listingId));
  }
}

let ok = 0;
let fail = 0;
for (const [promotionId, removeSet] of removeFromPromo) {
  try {
    const detail = promoDetails[promotionId] || (await loadMarkdownDetail(account, promotionId));
    // Skip already-ended conflicting
    if (CONFLICTING_PROMO_NAMES.some((re) => re.test(String(detail.name || "")))) continue;
    const ids = listingIdsFromDetail(detail);
    const nextIds = ids.filter((id) => !removeSet.has(String(id)));
    if (nextIds.length === ids.length) continue;
    if (nextIds.length === 0) {
      await endMarkdownNow(account, promotionId, detail);
      results.push({
        step: "end_empty_markdown",
        promotionId,
        name: detail.name,
        removed: removeSet.size,
        ok: Boolean(1),
      });
    } else {
      await updateMarkdownListingIds(account, promotionId, detail, nextIds);
      results.push({
        step: "strip_markdown_listings",
        promotionId,
        name: detail.name,
        removed: ids.length - nextIds.length,
        remaining: nextIds.length,
        ok: Boolean(1),
      });
    }
    ok += 1;
  } catch (err) {
    results.push({
      step: "strip_markdown_listings",
      promotionId,
      ok: Boolean(0),
      error: err instanceof Error ? err.message : String(err),
    });
    fail += 1;
  }
  await sleep(PACE_MS);
}

for (let i = 0; i < mismatches.length; i += 1) {
  const m = mismatches[i];
  try {
    const set = await setExactPrice(account, token, {
      sku: m.sku,
      listingId: m.listingId,
      cents: m.expected,
    });
    await sb.from("units").update({ ask_cents: m.expected }).eq("store_id", storeId).eq("sku", m.sku);
    results.push({
      step: "set_exact_price",
      sku: m.sku,
      listingId: m.listingId,
      from: m.tradingBuyerCents,
      to: m.expected,
      ...set,
      ok: Boolean(1),
    });
    ok += 1;
  } catch (err) {
    results.push({
      step: "set_exact_price",
      sku: m.sku,
      listingId: m.listingId,
      ok: Boolean(0),
      error: err instanceof Error ? err.message : String(err),
    });
    fail += 1;
  }
  if ((i + 1) % 25 === 0 || i + 1 === mismatches.length) {
    console.log(JSON.stringify({ phase: "fix_prices", progress: i + 1, of: mismatches.length, ok, fail }));
    writeFileSync(path.join(OUT, "apply-progress.json"), JSON.stringify({ ok, fail, results }));
  }
  await sleep(PACE_MS);
}

// DNS removes
const removes = sheetRows.filter((r) => r.remove || r.intent === "remove");
for (const r of removes) {
  const live = liveBySku.get(String(r.sku));
  const listingId = String(live?.listing_id || "").replace(/\D/g, "") || null;
  try {
    const { data: unit, error: loadErr } = await sb
      .from("units")
      .select("listing_specs")
      .eq("store_id", storeId)
      .eq("sku", r.sku)
      .maybeSingle();
    if (loadErr) throw loadErr;
    const specs = { ...(unit?.listing_specs || {}), do_not_list: Boolean(1) };
    const { error } = await sb
      .from("units")
      .update({ condition: "Defective", listing_specs: specs, show_on_website: Boolean(0), is_stocked: Boolean(0) })
      .eq("store_id", storeId)
      .eq("sku", r.sku);
    if (error) throw error;
    if (listingId) {
      try {
        await ebayFetchAccount(
          account,
          "POST",
          `/sell/inventory/v1/offer/withdraw_by_sku?sku=${encodeURIComponent(r.sku)}&marketplace_id=EBAY_US`,
          { listingId },
        );
      } catch {
        try {
          const { endTradingItem } = await import("../netlify/lib/ebay-trading.mjs");
          await endTradingItem(token, listingId, "NotAvailable", account);
        } catch (endErr) {
          results.push({
            step: "ebay_end_remove",
            sku: r.sku,
            ok: Boolean(0),
            error: endErr instanceof Error ? endErr.message : String(endErr),
          });
        }
      }
    }
    results.push({ step: "floor_remove_dns", sku: r.sku, ok: Boolean(1) });
    ok += 1;
  } catch (err) {
    results.push({
      step: "floor_remove_dns",
      sku: r.sku,
      ok: Boolean(0),
      error: err instanceof Error ? err.message : String(err),
    });
    fail += 1;
  }
}

await sleep(3000);
const postVerify = [];
for (const m of mismatches.slice(0, 40)) {
  try {
    const item = await getTradingItem(token, m.listingId);
    const buyer = dollarsToCents(item.price);
    postVerify.push({ sku: m.sku, expected: m.expected, tradingBuyerCents: buyer, ok: buyer === m.expected });
  } catch (err) {
    postVerify.push({ sku: m.sku, ok: Boolean(0), error: err instanceof Error ? err.message : String(err) });
  }
  await sleep(PACE_MS);
}

const applySummary = {
  at: new Date().toISOString(),
  targets: targets.length,
  preMatches: verify.filter((v) => v.ok).length,
  preMismatches: mismatches.length,
  ok,
  fail,
  promoEndResults,
  postVerifyMatches: postVerify.filter((p) => p.ok).length,
  postVerifyTotal: postVerify.length,
  postVerify,
};

writeFileSync(
  path.join(OUT, "apply-summary.json"),
  JSON.stringify({ applySummary, results, mismatches }, null, 2),
);
console.log(JSON.stringify({ done: Boolean(1), applySummary }, null, 2));
process.exit(fail ? 1 : 0);
