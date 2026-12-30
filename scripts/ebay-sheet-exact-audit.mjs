/**
 * Cross-check every annotated sheet SKU (~847) against live eBay buyer prices
 * and bring mismatches in line with the sheet.
 *
 * Sheet rules:
 *   X / keep_live           → buyer pays sheet live (no blanket % markdown)
 *   || + New price / set_new → buyer pays handwritten + 13.6% + 40¢ fee gross-up
 *   Remove                  → Floor DNS / Defective + end listing
 *   Cond notes              → Floor condition
 *
 *   node --experimental-strip-types scripts/ebay-sheet-exact-audit.mjs
 *   node --experimental-strip-types scripts/ebay-sheet-exact-audit.mjs --apply
 *   node --experimental-strip-types scripts/ebay-sheet-exact-audit.mjs --apply --skip-promo-end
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
import { getTradingItem } from "../netlify/lib/ebay-trading.mjs";

const APPLY = process.argv.includes("--apply");
const SKIP_PROMO_END = process.argv.includes("--skip-promo-end");
const SAMPLE_VERIFY = Math.max(0, Number(process.env.SHEET_AUDIT_SAMPLE || 40));
const PACE_MS = 180;
const OUT = path.join("ops", "ebay-sheet-exact-audit");
mkdirSync(OUT, { recursive: Boolean(1) });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const CONFLICTING_PROMO_NAMES = [
  /^Floor 35 percent off$/i,
  /^Floor 25 percent off$/i,
  /^45% off ends/i,
];

function mapCond(hand) {
  const s = String(hand || "").trim().toLowerCase();
  if (!s) return null;
  if (/^new\b/.test(s) && !/open/.test(s)) return "New";
  if (/\bob\b|open\s*box/.test(s)) return "Open box";
  if (/excellent/.test(s)) return "Used - Excellent";
  if (/used/.test(s)) return "Used - Excellent";
  return null;
}

function dollarsToCents(v) {
  const n = Number(v);
  if (!(n > 0)) return null;
  return Math.round(n * 100);
}

function expectedBuyerCents(row) {
  if (row.remove || row.intent === "remove") return null;
  if (row.intent === "set_new" && row.new_price_cents > 0) {
    return askWithEbayFeePassedThrough(row.new_price_cents);
  }
  if (row.intent === "keep_live") {
    return row.target_cents || row.sheet_live_cents || null;
  }
  if (row.intent === "unmarked" && (row.target_cents || row.sheet_live_cents)) {
    return row.target_cents || row.sheet_live_cents;
  }
  return null;
}

function isConflictingPromo(name) {
  const n = String(name || "");
  return CONFLICTING_PROMO_NAMES.some((re) => re.test(n));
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

function discountFromDetail(detail) {
  const disc = detail?.selectedInventoryDiscounts?.[0];
  const benefit = disc?.discountBenefit || {};
  const listingIds = disc?.inventoryCriterion?.listingIds || [];
  let kind = null;
  let value = null;
  if (benefit.percentageOffItem != null) {
    kind = "percent";
    value = Number(benefit.percentageOffItem);
  } else if (benefit.amountOffItem?.value != null) {
    kind = "amount";
    value = Number(benefit.amountOffItem.value);
  }
  return { listingIds: listingIds.map(String), kind, value, benefit, inventoryCriterion: disc?.inventoryCriterion };
}

function applyDiscounts(listCents, discounts) {
  let price = listCents;
  // Prefer amount-off sheet sales over blanket % when both present — but compute both
  // and take the minimum buyer price eBay would show (stacked markdowns don't stack;
  // eBay applies one. Empirically % blanket was winning on X keeps).
  const candidates = [listCents];
  for (const d of discounts) {
    if (d.kind === "percent" && d.value > 0) {
      candidates.push(Math.round(listCents * (1 - d.value / 100)));
    } else if (d.kind === "amount" && d.value > 0) {
      candidates.push(Math.max(0, listCents - Math.round(d.value * 100)));
    }
  }
  price = Math.min(...candidates);
  return price;
}

async function offerListCents(account, sku, listingId) {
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
  return {
    offerId: match?.offerId || null,
    listCents: dollars > 0 ? Math.round(dollars * 100) : null,
    status: match?.status || null,
  };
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
  // Drop undefined keys eBay rejects
  for (const k of Object.keys(body)) {
    if (body[k] === undefined) delete body[k];
  }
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
  for (const k of Object.keys(body)) {
    if (body[k] === undefined) delete body[k];
  }
  await ebayFetchAccount(
    account,
    "PUT",
    `/sell/marketing/v1/item_price_markdown/${encodeURIComponent(promotionId)}`,
    body,
  );
}

const truthPath = existsSync(path.join(OUT, "sheet-truth-v3.json"))
  ? path.join(OUT, "sheet-truth-v3.json")
  : existsSync(path.join(OUT, "sheet-truth-v2.json"))
    ? path.join(OUT, "sheet-truth-v2.json")
    : path.join(OUT, "sheet-truth-v1.json");
const truth = JSON.parse(readFileSync(truthPath, "utf8"));
const sheetRows = truth.rows || [];
const sheetBySku = new Map(sheetRows.map((r) => [String(r.sku), r]));

const sb = serviceClient();
const { data: unitStore } = await sb.from("units").select("store_id").limit(1);
const storeId = unitStore?.[0]?.store_id;
if (!storeId) throw new Error("no store");

const account = await loadEbayAccount(storeId, { username: "ikonikdeals2026" });
if (String(account.username).toLowerCase() !== "ikonikdeals2026") {
  throw new Error(`expected ikonikdeals2026 got ${account.username}`);
}
const token = await userTokenForAccount(account);

const skus = sheetRows.map((r) => String(r.sku));
const listedRows = [];
for (let i = 0; i < skus.length; i += 200) {
  const chunk = skus.slice(i, i + 200);
  const { data, error } = await sb
    .from("listings")
    .select("sku, listing_id, status, channel")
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
  if (!cur) {
    liveBySku.set(sku, row);
    continue;
  }
  const curLive = /^(listed|active|published)$/i.test(String(cur.status || ""));
  if (isLive && !curLive) liveBySku.set(sku, row);
}

const unitRows = [];
for (let i = 0; i < skus.length; i += 200) {
  const chunk = skus.slice(i, i + 200);
  const { data, error } = await sb
    .from("units")
    .select("sku, title, condition, msrp_cents, ask_cents, listing_specs, show_on_website, is_stocked")
    .eq("store_id", storeId)
    .in("sku", chunk);
  if (error) throw error;
  unitRows.push(...(data || []));
}
const unitBySku = new Map(unitRows.map((u) => [String(u.sku), u]));

console.log(JSON.stringify({ phase: "loaded", sheet: sheetRows.length, listings: listedRows.length, units: unitRows.length }, null, 2));

// 1) Load running markdowns + conflicting ones
const promos = await listAllPromotions(account);
const running = promos.filter((p) => String(p.promotionStatus || "").toUpperCase() === "RUNNING");
const conflicting = running.filter((p) => isConflictingPromo(p.name));
const sheetSalePromos = running.filter((p) => /^Floor MSRP sheet sale/i.test(String(p.name || "")));

const listingDiscountIndex = new Map(); // listingId -> [{promoId,name,kind,value}]
const promoDetails = {};

async function indexPromo(p) {
  const id = p.promotionId;
  try {
    const detail = await loadMarkdownDetail(account, id);
    promoDetails[id] = detail;
    const parsed = discountFromDetail(detail);
    for (const lid of parsed.listingIds) {
      if (!listingDiscountIndex.has(lid)) listingDiscountIndex.set(lid, []);
      listingDiscountIndex.get(lid).push({
        promotionId: id,
        name: detail.name || p.name,
        kind: parsed.kind,
        value: parsed.value,
        conflicting: isConflictingPromo(detail.name || p.name),
        sheetSale: /^Floor MSRP sheet sale/i.test(String(detail.name || p.name || "")),
      });
    }
    return { ok: Boolean(1), id, n: parsed.listingIds.length, name: detail.name };
  } catch (err) {
    return { ok: Boolean(0), id, error: err instanceof Error ? err.message : String(err) };
  }
}

const indexResults = [];
for (const p of [...conflicting, ...sheetSalePromos]) {
  indexResults.push(await indexPromo(p));
  await sleep(40);
}
// Also index other RUNNING markdowns that aren't sheet-sale (Sale event etc.) so we know membership
for (const p of running) {
  if (isConflictingPromo(p.name)) continue;
  if (/^Floor MSRP sheet sale/i.test(String(p.name || ""))) continue;
  if (String(p.promotionType || "") !== "MARKDOWN_SALE") continue;
  indexResults.push(await indexPromo(p));
  await sleep(40);
}

writeFileSync(
  path.join(OUT, "promo-index.json"),
  JSON.stringify({ at: new Date().toISOString(), running: running.length, conflicting: conflicting.map((p) => p.name), indexResults }, null, 2),
);

const promoEndResults = [];
if (APPLY && !SKIP_PROMO_END) {
  for (const p of conflicting) {
    try {
      const detail = promoDetails[p.promotionId] || (await loadMarkdownDetail(account, p.promotionId));
      await endMarkdownNow(account, p.promotionId, detail);
      promoEndResults.push({ name: p.name, promotionId: p.promotionId, ok: Boolean(1) });
      // Drop from index so buyer calc ignores them
      const parsed = discountFromDetail(detail);
      for (const lid of parsed.listingIds) {
        const arr = listingDiscountIndex.get(lid) || [];
        listingDiscountIndex.set(
          lid,
          arr.filter((d) => d.promotionId !== p.promotionId),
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
  // After ending blanket %, wait briefly for eBay to settle
  await sleep(2000);
}

console.log(
  JSON.stringify(
    {
      phase: "promos",
      running: running.length,
      conflicting: conflicting.map((p) => p.name),
      ended: promoEndResults.filter((r) => r.ok).map((r) => r.name),
      endFails: promoEndResults.filter((r) => !r.ok),
    },
    null,
    2,
  ),
);

// 2) Diff every sheet SKU
const audit = [];
const mismatches = [];
const missingLive = [];
const removes = [];
const condUpdates = [];
const noTarget = [];

let i = 0;
for (const row of sheetRows) {
  i += 1;
  const sku = String(row.sku);
  const live = liveBySku.get(sku);
  const unit = unitBySku.get(sku);
  const listingId = String(live?.listing_id || "").replace(/\D/g, "");
  const expected = expectedBuyerCents(row);

  const floorCond = mapCond(row.cond_handwritten);
  const currentCond = String(unit?.condition || "");
  const forceExcellent =
    !floorCond &&
    !row.remove &&
    /used|good|fair|excellent|pre-?owned/i.test(currentCond) &&
    !/^new\b/i.test(currentCond) &&
    !/open\s*box/i.test(currentCond);
  if (row.remove) {
    removes.push({ sku, listingId: listingId || null, note: row.note });
  } else if (floorCond || forceExcellent) {
    const to = floorCond || "Used - Excellent";
    if (to !== currentCond) {
      condUpdates.push({
        sku,
        from: currentCond,
        to,
        source: floorCond ? "handwritten" : "global_used_excellent",
      });
    }
  }

  if (!listingId || !/listed|active|published/i.test(String(live?.status || ""))) {
    missingLive.push({
      sku,
      intent: row.intent,
      expected,
      listingStatus: live?.status || null,
      listingId: listingId || null,
    });
    continue;
  }

  if (!(expected > 0) && !row.remove) {
    noTarget.push({ sku, intent: row.intent, ok_mark: row.ok_mark, page: row.page });
  }

  let listCents = null;
  let offerId = null;
  try {
    const offer = await offerListCents(account, sku, listingId);
    listCents = offer.listCents;
    offerId = offer.offerId;
  } catch (err) {
    audit.push({
      sku,
      listingId,
      intent: row.intent,
      expected,
      ok: Boolean(0),
      error: err instanceof Error ? err.message : String(err),
    });
    mismatches.push({ sku, listingId, intent: row.intent, expected, reason: "offer_fetch_failed" });
    await sleep(PACE_MS);
    continue;
  }

  const discounts = listingDiscountIndex.get(listingId) || [];
  // After ending conflicting promos we already stripped them from the index when APPLY
  const activeDiscounts = APPLY && !SKIP_PROMO_END ? discounts.filter((d) => !d.conflicting) : discounts;
  const computedBuyer = listCents != null ? applyDiscounts(listCents, activeDiscounts) : null;

  const rowOut = {
    sku,
    listingId,
    offerId,
    intent: row.intent,
    handwrittenCents: row.new_price_cents || null,
    expectedBuyerCents: expected,
    listCents,
    computedBuyerCents: computedBuyer,
    discounts: activeDiscounts.map((d) => ({ name: d.name, kind: d.kind, value: d.value })),
    title: unit?.title || null,
    floorCondition: unit?.condition || null,
    floorAskCents: unit?.ask_cents ?? null,
  };

  if (row.remove) {
    rowOut.action = "remove_dns";
    audit.push(rowOut);
  } else if (!(expected > 0)) {
    rowOut.action = "no_target";
    rowOut.ok = Boolean(1);
    audit.push(rowOut);
  } else if (computedBuyer === expected) {
    rowOut.ok = Boolean(1);
    rowOut.action = "match";
    audit.push(rowOut);
  } else {
    rowOut.ok = Boolean(0);
    rowOut.action = "fix_price";
    rowOut.deltaCents = (computedBuyer ?? 0) - expected;
    audit.push(rowOut);
    mismatches.push(rowOut);
  }

  if (i % 50 === 0 || i === sheetRows.length) {
    console.log(JSON.stringify({ phase: "audit", progress: i, of: sheetRows.length, mismatches: mismatches.length }));
    writeFileSync(path.join(OUT, "audit-progress.json"), JSON.stringify({ i, mismatches: mismatches.length }));
  }
  await sleep(60);
}

// Sample Trading verify on mismatches + matches
const verifySample = [];
const verifyPool = [
  ...mismatches.filter((m) => m.listingId).slice(0, Math.ceil(SAMPLE_VERIFY / 2)),
  ...audit.filter((a) => a.ok && a.listingId).slice(0, Math.floor(SAMPLE_VERIFY / 2)),
];
for (const row of verifyPool) {
  try {
    const item = await getTradingItem(token, row.listingId);
    const liveBuyer = dollarsToCents(item.price);
    verifySample.push({
      sku: row.sku,
      listingId: row.listingId,
      expected: row.expectedBuyerCents,
      computed: row.computedBuyerCents,
      tradingBuyerCents: liveBuyer,
      matchExpected: liveBuyer === row.expectedBuyerCents,
      matchComputed: liveBuyer === row.computedBuyerCents,
    });
  } catch (err) {
    verifySample.push({
      sku: row.sku,
      listingId: row.listingId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  await sleep(PACE_MS);
}

const summary = {
  at: new Date().toISOString(),
  apply: APPLY,
  sheetRows: sheetRows.length,
  liveOnEbay: audit.length,
  matches: audit.filter((a) => a.ok && a.action === "match").length,
  mismatches: mismatches.length,
  missingLive: missingLive.length,
  noTarget: noTarget.length,
  removes: removes.length,
  condUpdates: condUpdates.length,
  conflictingEnded: promoEndResults.filter((r) => r.ok).map((r) => r.name),
  intents: sheetRows.reduce((acc, r) => {
    acc[r.intent] = (acc[r.intent] || 0) + 1;
    return acc;
  }, {}),
};

writeFileSync(
  path.join(OUT, APPLY ? "audit-before-fix.json" : "audit-dry.json"),
  JSON.stringify({ summary, verifySample, mismatches, missingLive, noTarget, removes, condUpdates, audit }, null, 2),
);
console.log(JSON.stringify({ phase: "audit_done", summary, verifySample: verifySample.slice(0, 8) }, null, 2));

if (!APPLY) {
  console.log("Dry-run only. Re-run with --apply to end conflicting promos and fix mismatches.");
  process.exit(0);
}

const results = [...promoEndResults.map((r) => ({ step: "end_conflicting_promo", ...r }))];
let ok = 0;
let fail = 0;

// Floor condition + DNS
for (const c of condUpdates) {
  try {
    const { error } = await sb.from("units").update({ condition: c.to }).eq("store_id", storeId).eq("sku", c.sku);
    if (error) throw error;
    results.push({ step: "floor_condition", sku: c.sku, to: c.to, ok: Boolean(1) });
    ok += 1;
  } catch (err) {
    results.push({
      step: "floor_condition",
      sku: c.sku,
      ok: Boolean(0),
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
    const specs = { ...(unit?.listing_specs || {}), do_not_list: Boolean(1) };
    const { error } = await sb
      .from("units")
      .update({ condition: "Defective", listing_specs: specs, show_on_website: Boolean(0), is_stocked: Boolean(0) })
      .eq("store_id", storeId)
      .eq("sku", r.sku);
    if (error) throw error;
    if (r.listingId) {
      try {
        await ebayFetchAccount(
          account,
          "POST",
          `/sell/inventory/v1/offer/withdraw_by_sku?sku=${encodeURIComponent(r.sku)}&marketplace_id=EBAY_US`,
          { listingId: r.listingId },
        );
      } catch (endErr) {
        results.push({
          step: "ebay_end_remove",
          sku: r.sku,
          ok: Boolean(0),
          error: endErr instanceof Error ? endErr.message : String(endErr),
        });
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

// Price fixes: strip SKU from sheet-sale / other markdowns, set list = expected buyer
const sheetSaleDetailsNeeded = new Map(); // promoId -> Set of listingIds to REMOVE
for (const m of mismatches) {
  if (!(m.expectedBuyerCents > 0) || !m.listingId) continue;
  for (const d of m.discounts || []) {
    if (!sheetSaleDetailsNeeded.has(d.name)) {
      // find promo id by name from index
    }
  }
  for (const d of listingDiscountIndex.get(m.listingId) || []) {
    if (d.conflicting) continue; // already ended
    if (!sheetSaleDetailsNeeded.has(d.promotionId)) sheetSaleDetailsNeeded.set(d.promotionId, new Set());
    sheetSaleDetailsNeeded.get(d.promotionId).add(String(m.listingId));
  }
}

for (const [promotionId, removeSet] of sheetSaleDetailsNeeded) {
  try {
    const detail = promoDetails[promotionId] || (await loadMarkdownDetail(account, promotionId));
    const parsed = discountFromDetail(detail);
    const nextIds = parsed.listingIds.filter((id) => !removeSet.has(String(id)));
    if (nextIds.length === 0) {
      await endMarkdownNow(account, promotionId, detail);
      results.push({
        step: "end_empty_markdown",
        promotionId,
        name: detail.name,
        removed: [...removeSet].length,
        ok: Boolean(1),
      });
    } else if (nextIds.length !== parsed.listingIds.length) {
      await updateMarkdownListingIds(account, promotionId, detail, nextIds);
      results.push({
        step: "strip_markdown_listings",
        promotionId,
        name: detail.name,
        removed: [...removeSet].length,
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

for (let idx = 0; idx < mismatches.length; idx += 1) {
  const m = mismatches[idx];
  if (!(m.expectedBuyerCents > 0) || !m.listingId) continue;
  try {
    const amount = centsToEbayAmount(m.expectedBuyerCents);
    const offerId = await setListViaInventory(account, m.sku, m.listingId, amount);
    // Keep Floor ask in sync with buyer-facing sheet price
    await sb.from("units").update({ ask_cents: m.expectedBuyerCents }).eq("store_id", storeId).eq("sku", m.sku);
    results.push({
      step: "set_exact_price",
      sku: m.sku,
      listingId: m.listingId,
      offerId,
      fromComputed: m.computedBuyerCents,
      to: m.expectedBuyerCents,
      amount,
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
  if ((idx + 1) % 25 === 0 || idx + 1 === mismatches.length) {
    console.log(JSON.stringify({ phase: "fix_prices", progress: idx + 1, of: mismatches.length, ok, fail }));
    writeFileSync(path.join(OUT, "apply-progress.json"), JSON.stringify({ ok, fail, results }, null, 2));
  }
  await sleep(PACE_MS);
}

// Post-fix sample verify
await sleep(2500);
const postVerify = [];
for (const m of mismatches.filter((x) => x.listingId).slice(0, 30)) {
  try {
    const item = await getTradingItem(token, m.listingId);
    const liveBuyer = dollarsToCents(item.price);
    postVerify.push({
      sku: m.sku,
      expected: m.expectedBuyerCents,
      tradingBuyerCents: liveBuyer,
      ok: liveBuyer === m.expectedBuyerCents,
    });
  } catch (err) {
    postVerify.push({ sku: m.sku, ok: Boolean(0), error: err instanceof Error ? err.message : String(err) });
  }
  await sleep(PACE_MS);
}

const applySummary = {
  ...summary,
  appliedAt: new Date().toISOString(),
  ok,
  fail,
  postVerifyMatches: postVerify.filter((p) => p.ok).length,
  postVerify: postVerify.slice(0, 30),
};

writeFileSync(
  path.join(OUT, "apply-summary.json"),
  JSON.stringify({ applySummary, promoEndResults, results, mismatches }, null, 2),
);
console.log(JSON.stringify({ done: Boolean(1), applySummary }, null, 2));
process.exit(fail ? 1 : 0);
