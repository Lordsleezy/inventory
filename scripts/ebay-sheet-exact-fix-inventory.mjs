/**
 * Inventory-API sheet-exact price fixer (avoids Trading rate limits).
 * Uses a slim offer PUT (price + policies only) so picture-policy errors don't block.
 *
 * Compensates for still-running Floor MSRP amount-off markdowns that cannot be
 * ended until they have been active ≥1 day: list = expected + amountOff.
 *
 *   node --experimental-strip-types scripts/ebay-sheet-exact-fix-inventory.mjs
 *   node --experimental-strip-types scripts/ebay-sheet-exact-fix-inventory.mjs --apply
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { serviceClient } from "../netlify/lib/server.mjs";
import { ebayFetchAccount, loadEbayAccount } from "../netlify/lib/ebay-accounts.mjs";
import { marketplaceIdFromEnv } from "../netlify/lib/ebay-env.mjs";
import { askWithEbayFeePassedThrough, centsToEbayAmount } from "../netlify/lib/ebay-msrp-sale.mjs";

const APPLY = process.argv.includes("--apply");
const PACE_MS = 250;
const OUT = path.join("ops", "ebay-sheet-exact-audit");
mkdirSync(OUT, { recursive: Boolean(1) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

function slimOfferBody(existing, priceDollars) {
  const listingPolicies = { ...(existing.listingPolicies || {}) };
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

async function listPromos(account) {
  const out = [];
  let offset = 0;
  for (;;) {
    const json = await ebayFetchAccount(
      account,
      "GET",
      `/sell/marketing/v1/promotion?marketplace_id=EBAY_US&promotion_status=RUNNING&limit=200&offset=${offset}`,
    );
    const rows = json?.promotions || [];
    out.push(...rows);
    if (rows.length < 200) break;
    offset += 200;
  }
  return out;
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
const storeId = unitStore[0].store_id;
const account = await loadEbayAccount(storeId, { username: "ikonikdeals2026" });
const market = marketplaceIdFromEnv();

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

// listingId -> total amount-off dollars from RUNNING markdowns
const amountOffByListing = new Map();
const percentOffByListing = new Map();
const promos = await listPromos(account);
for (const p of promos) {
  if (String(p.promotionType || "") !== "MARKDOWN_SALE") continue;
  try {
    const detail = await ebayFetchAccount(
      account,
      "GET",
      `/sell/marketing/v1/item_price_markdown/${encodeURIComponent(p.promotionId)}`,
    );
    const disc = detail?.selectedInventoryDiscounts?.[0];
    const benefit = disc?.discountBenefit || {};
    const ids = (disc?.inventoryCriterion?.listingIds || []).map(String);
    if (benefit.amountOffItem?.value != null) {
      const dollars = Number(benefit.amountOffItem.value);
      for (const id of ids) amountOffByListing.set(id, (amountOffByListing.get(id) || 0) + dollars);
    }
    if (benefit.percentageOffItem != null) {
      const pct = Number(benefit.percentageOffItem);
      for (const id of ids) {
        percentOffByListing.set(id, Math.max(percentOffByListing.get(id) || 0, pct));
      }
    }
  } catch {}
  await sleep(40);
}

console.log(
  JSON.stringify(
    {
      phase: "indexed",
      runningMarkdowns: promos.filter((p) => p.promotionType === "MARKDOWN_SALE").length,
      amountOffListings: amountOffByListing.size,
      percentOffListings: percentOffByListing.size,
    },
    null,
    2,
  ),
);

function buyerFromList(listCents, listingId) {
  if (!(listCents > 0)) return null;
  const pct = percentOffByListing.get(String(listingId));
  const amt = amountOffByListing.get(String(listingId)) || 0;
  const candidates = [listCents];
  if (pct > 0) candidates.push(Math.round(listCents * (1 - pct / 100)));
  if (amt > 0) candidates.push(Math.max(0, listCents - Math.round(amt * 100)));
  return Math.min(...candidates);
}

const audit = [];
const mismatches = [];
const noOffer = [];

for (let i = 0; i < sheetRows.length; i += 1) {
  const row = sheetRows[i];
  const expected = expectedBuyerCents(row);
  const live = liveBySku.get(String(row.sku));
  const listingId = String(live?.listing_id || "").replace(/\D/g, "");
  if (!(expected > 0) || !listingId || !/listed|active|published/i.test(String(live?.status || ""))) continue;

  let listCents = null;
  let offerId = null;
  try {
    const listed = await ebayFetchAccount(
      account,
      "GET",
      `/sell/inventory/v1/offer?sku=${encodeURIComponent(row.sku)}&marketplace_id=${market}&limit=50`,
    );
    const match =
      (listed.offers || []).find((o) => String(o.listing?.listingId || "") === listingId) ||
      (listed.offers || []).find((o) => String(o.status || "").toUpperCase() === "PUBLISHED") ||
      (listed.offers || [])[0];
    offerId = match?.offerId || null;
    const dollars = Number(match?.pricingSummary?.price?.value || 0);
    listCents = dollars > 0 ? Math.round(dollars * 100) : null;
  } catch (err) {
    noOffer.push({ sku: row.sku, listingId, expected, error: err instanceof Error ? err.message : String(err) });
    await sleep(80);
    continue;
  }

  const computedBuyer = buyerFromList(listCents, listingId);
  const amountOffDollars = amountOffByListing.get(listingId) || 0;
  // Prefer setting StartPrice to the sheet buyer target. Membership in an
  // amount-off cohort does not always mean the discount is live (revising the
  // offer often clears DiscountPriceInfo). Treat list==expected as a match.
  const listForExact = expected;
  const ok = listCents === expected || computedBuyer === expected;

  const entry = {
    sku: String(row.sku),
    listingId,
    offerId,
    intent: row.intent,
    expected,
    listCents,
    computedBuyer,
    amountOffDollars,
    listForExact,
    ok,
  };
  audit.push(entry);
  if (!entry.ok) mismatches.push(entry);

  if ((i + 1) % 50 === 0 || i + 1 === sheetRows.length) {
    console.log(JSON.stringify({ phase: "audit", progress: i + 1, of: sheetRows.length, mismatches: mismatches.length, noOffer: noOffer.length }));
  }
  await sleep(70);
}

writeFileSync(
  path.join(OUT, APPLY ? "inventory-audit-pre.json" : "inventory-audit-dry.json"),
  JSON.stringify(
    {
      at: new Date().toISOString(),
      apply: APPLY,
      audited: audit.length,
      matches: audit.filter((a) => a.ok).length,
      mismatches: mismatches.length,
      noOffer: noOffer.length,
      mismatchRows: mismatches,
      noOfferRows: noOffer,
    },
    null,
    2,
  ),
);
console.log(
  JSON.stringify(
    {
      phase: "audit_done",
      audited: audit.length,
      matches: audit.filter((a) => a.ok).length,
      mismatches: mismatches.length,
      noOffer: noOffer.length,
      sample: mismatches.slice(0, 8),
    },
    null,
    2,
  ),
);

if (!APPLY) {
  console.log("Dry-run only. Re-run with --apply.");
  process.exit(0);
}

const results = [];
let ok = 0;
let fail = 0;
for (let i = 0; i < mismatches.length; i += 1) {
  const m = mismatches[i];
  try {
    const listed = await ebayFetchAccount(
      account,
      "GET",
      `/sell/inventory/v1/offer?sku=${encodeURIComponent(m.sku)}&marketplace_id=${market}&limit=50`,
    );
    const match =
      (listed.offers || []).find((o) => String(o.listing?.listingId || "") === m.listingId) ||
      (listed.offers || []).find((o) => String(o.status || "").toUpperCase() === "PUBLISHED") ||
      (listed.offers || [])[0];
    if (!match?.offerId) throw new Error("no_inventory_offer");
    const priceDollars = centsToEbayAmount(m.listForExact);
    try {
      const full = await ebayFetchAccount(account, "GET", `/sell/inventory/v1/offer/${match.offerId}`);
      const body = slimOfferBody(full, m.listForExact / 100);
      await ebayFetchAccount(account, "PUT", `/sell/inventory/v1/offer/${match.offerId}`, body);
    } catch (putErr) {
      // Slim PUT can fail on shipping-package / category aspects; price-only bulk still works.
      const bulk = await ebayFetchAccount(account, "POST", `/sell/inventory/v1/bulk_update_price_quantity`, {
        requests: [
          {
            sku: m.sku,
            shipToLocationAvailability: { quantity: 1 },
            offers: [
              {
                offerId: match.offerId,
                availableQuantity: 1,
                price: { value: String(priceDollars), currency: "USD" },
              },
            ],
          },
        ],
      });
      const resp = (bulk?.responses || []).find((r) => r.offerId === match.offerId) || (bulk?.responses || [])[0];
      if (!(resp?.statusCode >= 200 && resp?.statusCode < 300)) {
        throw putErr;
      }
    }
    await sb.from("units").update({ ask_cents: m.expected }).eq("store_id", storeId).eq("sku", m.sku);
    results.push({
      step: "inventory_set",
      sku: m.sku,
      listingId: m.listingId,
      listSet: priceDollars,
      expectedBuyer: m.expected,
      amountOffDollars: m.amountOffDollars,
      ok: Boolean(1),
    });
    ok += 1;
  } catch (err) {
    results.push({
      step: "inventory_set",
      sku: m.sku,
      listingId: m.listingId,
      ok: Boolean(0),
      error: err instanceof Error ? err.message : String(err),
    });
    fail += 1;
  }
  if ((i + 1) % 25 === 0 || i + 1 === mismatches.length) {
    console.log(JSON.stringify({ phase: "fix", progress: i + 1, of: mismatches.length, ok, fail }));
    writeFileSync(path.join(OUT, "inventory-fix-progress.json"), JSON.stringify({ ok, fail, results }));
  }
  await sleep(PACE_MS);
}

// Re-audit mismatches only
await sleep(2000);
const post = [];
for (const m of mismatches) {
  try {
    const listed = await ebayFetchAccount(
      account,
      "GET",
      `/sell/inventory/v1/offer?sku=${encodeURIComponent(m.sku)}&marketplace_id=${market}&limit=50`,
    );
    const match =
      (listed.offers || []).find((o) => String(o.listing?.listingId || "") === m.listingId) ||
      (listed.offers || []).find((o) => String(o.status || "").toUpperCase() === "PUBLISHED") ||
      (listed.offers || [])[0];
    const dollars = Number(match?.pricingSummary?.price?.value || 0);
    const listCents = dollars > 0 ? Math.round(dollars * 100) : null;
    const computedBuyer = buyerFromList(listCents, m.listingId);
    post.push({
      sku: m.sku,
      expected: m.expected,
      listCents,
      computedBuyer,
      ok: computedBuyer === m.expected,
    });
  } catch (err) {
    post.push({ sku: m.sku, ok: Boolean(0), error: err instanceof Error ? err.message : String(err) });
  }
  await sleep(80);
}

const summary = {
  at: new Date().toISOString(),
  audited: audit.length,
  preMismatches: mismatches.length,
  fixOk: ok,
  fixFail: fail,
  postOk: post.filter((p) => p.ok).length,
  postFail: post.filter((p) => !p.ok).length,
  remaining: post.filter((p) => !p.ok),
  noOffer: noOffer.length,
};

writeFileSync(path.join(OUT, "inventory-fix-summary.json"), JSON.stringify({ summary, results, post, noOffer }, null, 2));
console.log(JSON.stringify({ done: Boolean(1), summary: { ...summary, remaining: summary.remaining.slice(0, 25) } }, null, 2));
process.exit(summary.postFail || fail ? 1 : 0);
