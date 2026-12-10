/**
 * Live sweep (ikonikdeals2026): raise every published eBay ask by 9%,
 * then round up to .99. Shipping policy unchanged.
 *
 *   node --experimental-strip-types scripts/ebay-plus9-all-99.mjs
 *   node --experimental-strip-types scripts/ebay-plus9-all-99.mjs --apply
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { serviceClient } from "../netlify/lib/server.mjs";
import { loadEbayAccount, ebayFetchAccount, userTokenForAccount } from "../netlify/lib/ebay-accounts.mjs";
import { roundUpEnding } from "../netlify/lib/ebay-price.mjs";
import { reviseFixedPricePriceAndShipping } from "../netlify/lib/ebay-trading.mjs";
import { sheetSkuSet, shouldSkipSheetLockedSku } from "../netlify/lib/sheet-price-lock.mjs";

const APPLY = process.argv.includes("--apply");
const PCT = 1.09;
const ENDING = 99;
const BULK = 20;
const OUT = path.join("ops", "ebay-plus9-all-99");
mkdirSync(OUT, { recursive: Boolean(1) }); // pragma: allowlist secret
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sb = serviceClient();
const { data: unitStore } = await sb.from("units").select("store_id").limit(1);
const storeId = unitStore[0].store_id;
const account = await loadEbayAccount(storeId, { username: "ikonikdeals2026" });
const token = await userTokenForAccount(account);
const lockedSkus = sheetSkuSet();

const { data: listed } = await sb
  .from("listings")
  .select("sku, listing_id, offer_id, status")
  .eq("store_id", storeId)
  .eq("channel", "ebay")
  .eq("status", "listed");

const skus = (listed || []).map((r) => String(r.sku));
const { data: units } = await sb.from("units").select("sku, ask_cents").eq("store_id", storeId).in("sku", skus);
const askBy = new Map((units || []).map((u) => [String(u.sku), Math.round(Number(u.ask_cents) || 0)]));

const plan = [];
let skipped = 0;
let sheetSkipped = 0;
let fetchFail = 0;
let tradingOnly = 0;
for (let i = 0; i < (listed || []).length; i += 1) {
  const row = listed[i];
  if (shouldSkipSheetLockedSku(row.sku, { skuSet: lockedSkus })) {
    sheetSkipped += 1;
    skipped += 1;
    continue;
  }
  const offerId = row.offer_id;
  const listingId = String(row.listing_id || "").replace(/\D/g, "");
  if (!offerId) {
    const liveCents = askBy.get(String(row.sku)) || 0;
    if (!(liveCents > 0) || !listingId) {
      skipped += 1;
      continue;
    }
    const toCents = roundUpEnding(Math.round(liveCents * PCT), ENDING);
    if (toCents === liveCents) {
      skipped += 1;
      continue;
    }
    tradingOnly += 1;
    plan.push({
      sku: String(row.sku),
      listingId,
      offerId: "",
      qty: 1,
      fromCents: liveCents,
      toCents,
      deltaCents: toCents - liveCents,
      via: "trading",
    });
    continue;
  }
  try {
    const offer = await ebayFetchAccount(account, "GET", `/sell/inventory/v1/offer/${offerId}`);
    const liveCents = Math.round(Number(offer?.pricingSummary?.price?.value || 0) * 100);
    if (!(liveCents > 0)) {
      skipped += 1;
      await sleep(30);
      continue;
    }
    const toCents = roundUpEnding(Math.round(liveCents * PCT), ENDING);
    if (toCents === liveCents) {
      skipped += 1;
      await sleep(30);
      continue;
    }
    plan.push({
      sku: String(row.sku),
      listingId,
      offerId: String(offerId),
      qty: offer.availableQuantity ?? 1,
      fromCents: liveCents,
      toCents,
      deltaCents: toCents - liveCents,
      via: "inventory",
    });
  } catch (err) {
    fetchFail += 1;
    const liveCents = askBy.get(String(row.sku)) || 0;
    if (liveCents > 0 && listingId) {
      const toCents = roundUpEnding(Math.round(liveCents * PCT), ENDING);
      if (toCents !== liveCents) {
        tradingOnly += 1;
        plan.push({
          sku: String(row.sku),
          listingId,
          offerId: String(offerId),
          qty: 1,
          fromCents: liveCents,
          toCents,
          deltaCents: toCents - liveCents,
          via: "trading",
        });
      } else skipped += 1;
    } else {
      plan.push({
        sku: String(row.sku),
        listingId,
        offerId: String(offerId),
        ok: 0,
        error: String(err?.message || err).slice(0, 180),
        action: "fetch_fail",
      });
    }
  }
  if ((i + 1) % 50 === 0 || i + 1 === listed.length) {
    console.log(JSON.stringify({ phase: "scan", progress: i + 1, of: listed.length, plan: plan.filter((p) => p.toCents).length, skipped, sheetSkipped, fetchFail, tradingOnly }));
  }
  await sleep(35);
}

const actionable = plan.filter((p) => p.toCents > 0);
writeFileSync(
  path.join(OUT, "plan.json"),
  JSON.stringify(
    {
      at: new Date().toISOString(),
      apply: APPLY ? 1 : 0,
      pct: PCT,
      listed: (listed || []).length,
      n: actionable.length,
      skipped,
      sheetSkipped,
      fetchFail,
      sample: actionable.slice(0, 12),
      plan: actionable,
    },
    null,
    2,
  ) + "\n",
);

const deltas = actionable.map((p) => p.deltaCents);
const sumFrom = actionable.reduce((n, p) => n + p.fromCents, 0);
const sumTo = actionable.reduce((n, p) => n + p.toCents, 0);
console.log(
  JSON.stringify(
    {
      phase: "plan",
      listed: (listed || []).length,
      n: actionable.length,
      skipped,
      sheetSkipped,
      fetchFail,
      avgDeltaCents: deltas.length ? Math.round(deltas.reduce((a, b) => a + b, 0) / deltas.length) : 0,
      sumFromCents: sumFrom,
      sumToCents: sumTo,
      sample: actionable.slice(0, 8),
    },
    null,
    2,
  ),
);

if (!APPLY) {
  console.log("Dry-run. Pass --apply to update live offers.");
  process.exit(0);
}

const results = [];
let ok = 0;
let fail = 0;

async function syncFloor(row) {
  await sb.from("units").update({ ask_cents: row.toCents }).eq("store_id", storeId).eq("sku", row.sku);
  await sb
    .from("ebay_drafts")
    .update({ price_cents: row.toCents, updated_at: new Date().toISOString() })
    .eq("store_id", storeId)
    .eq("sku", row.sku);
}

async function applyTrading(row) {
  await reviseFixedPricePriceAndShipping(token, { itemId: row.listingId, price: row.toCents / 100 }, account);
  await syncFloor(row);
  results.push({ ...row, ok: 1, via: "trading" });
  ok += 1;
}

async function applyOne(row) {
  if (!row.offerId || row.via === "trading") {
    await applyTrading(row);
    return;
  }
  try {
    await ebayFetchAccount(account, "POST", `/sell/inventory/v1/bulk_update_price_quantity`, {
      requests: [
        {
          sku: row.sku,
          shipToLocationAvailability: { quantity: row.qty },
          offers: [
            {
              offerId: row.offerId,
              availableQuantity: row.qty,
              price: { value: (row.toCents / 100).toFixed(2), currency: "USD" },
            },
          ],
        },
      ],
    });
  } catch (bulkErr) {
    if (!row.listingId) throw bulkErr;
    try {
      await reviseFixedPricePriceAndShipping(
        token,
        { itemId: row.listingId, price: row.toCents / 100 },
        account,
      );
    } catch (tradeErr) {
      throw new Error(String(tradeErr?.message || tradeErr || bulkErr?.message || bulkErr).slice(0, 280));
    }
  }
  await syncFloor(row);
  results.push({ ...row, ok: 1 });
  ok += 1;
}

const inventoryRows = actionable.filter((p) => p.offerId && p.via !== "trading");
const tradingRows = actionable.filter((p) => !p.offerId || p.via === "trading");

for (let i = 0; i < inventoryRows.length; i += BULK) {
  const chunk = inventoryRows.slice(i, i + BULK);
  let responses = [];
  try {
    const resp = await ebayFetchAccount(account, "POST", `/sell/inventory/v1/bulk_update_price_quantity`, {
      requests: chunk.map((row) => ({
        sku: row.sku,
        shipToLocationAvailability: { quantity: row.qty },
        offers: [
          {
            offerId: row.offerId,
            availableQuantity: row.qty,
            price: { value: (row.toCents / 100).toFixed(2), currency: "USD" },
          },
        ],
      })),
    });
    responses = resp?.responses || [];
  } catch (chunkErr) {
    // Whole chunk rejected — fall back per SKU.
    for (const row of chunk) {
      try {
        await applyOne(row);
      } catch (err) {
        results.push({ ...row, ok: 0, error: String(err?.message || err).slice(0, 300) });
        fail += 1;
      }
      await sleep(120);
    }
    console.log(JSON.stringify({ phase: "apply", progress: Math.min(i + BULK, actionable.length), of: actionable.length, ok, fail, via: "fallback", chunkErr: String(chunkErr?.message || chunkErr).slice(0, 120) }));
    await sleep(250);
    continue;
  }

  const byOffer = new Map(responses.filter((r) => r.offerId).map((r) => [String(r.offerId), r]));
  const bySku = new Map(responses.filter((r) => r.sku && !r.offerId).map((r) => [String(r.sku), r]));
  for (const row of chunk) {
    const r = byOffer.get(row.offerId) || bySku.get(row.sku);
    const status = Number(r?.statusCode || r?.status || 0);
    const okRow = status >= 200 && status < 300;
    if (okRow) {
      await syncFloor(row);
      results.push({ ...row, ok: 1, via: "bulk" });
      ok += 1;
      continue;
    }
    try {
      await applyOne(row);
    } catch (err) {
      const detail = r?.errors?.[0]?.message || err?.message || err;
      results.push({ ...row, ok: 0, error: String(detail).slice(0, 300) });
      fail += 1;
    }
    await sleep(80);
  }
  console.log(JSON.stringify({ phase: "apply-inventory", progress: Math.min(i + BULK, inventoryRows.length), of: inventoryRows.length, ok, fail }));
  await sleep(250);
}

for (let i = 0; i < tradingRows.length; i += 1) {
  const row = tradingRows[i];
  try {
    await applyTrading(row);
  } catch (err) {
    results.push({ ...row, ok: 0, error: String(err?.message || err).slice(0, 300) });
    fail += 1;
  }
  if ((i + 1) % 10 === 0 || i + 1 === tradingRows.length) {
    console.log(JSON.stringify({ phase: "apply-trading", progress: i + 1, of: tradingRows.length, ok, fail }));
  }
  await sleep(350);
}

writeFileSync(
  path.join(OUT, "apply.json"),
  JSON.stringify({ at: new Date().toISOString(), ok, fail, results }, null, 2) + "\n",
);
console.log(JSON.stringify({ phase: "done", ok, fail, inventory: inventoryRows.length, trading: tradingRows.length }, null, 2));
