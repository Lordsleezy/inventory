/**
 * Revert sheet SKUs to handwritten scan prices + 9% promo cover (.99).
 *
 * Source: ops/ebay-sheet-plus9-lock/sheet-truth-v3.json
 * Lock: sheetBase × 1.09 → .99 (see netlify/lib/sheet-price-lock.mjs)
 *
 *   node --experimental-strip-types scripts/ebay-sheet-plus9-lock.mjs
 *   node --experimental-strip-types scripts/ebay-sheet-plus9-lock.mjs --apply
 *   node --experimental-strip-types scripts/ebay-sheet-plus9-lock.mjs --apply --floor-only
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { serviceClient } from "../netlify/lib/server.mjs";
import { loadEbayAccount, ebayFetchAccount, userTokenForAccount } from "../netlify/lib/ebay-accounts.mjs";
import { marketplaceIdFromEnv } from "../netlify/lib/ebay-env.mjs";
import { reviseFixedPricePriceAndShipping } from "../netlify/lib/ebay-trading.mjs";
import { centsToEbayAmount } from "../netlify/lib/ebay-msrp-sale.mjs";
import { loadSheetTruth, sheetBaseCents, sheetLockedCents } from "../netlify/lib/sheet-price-lock.mjs";

const APPLY = process.argv.includes("--apply");
const FLOOR_ONLY = process.argv.includes("--floor-only");
const BULK = 20;
const PACE_MS = 250;
const OUT = path.join("ops", "ebay-sheet-plus9-lock");
mkdirSync(OUT, { recursive: Boolean(1) }); // pragma: allowlist secret
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const truth = loadSheetTruth(path.join(OUT, "sheet-truth-v3.json"));
const sheetRows = truth.rows.filter((r) => !(r.remove || r.intent === "remove"));

const sb = serviceClient();
const { data: unitStore } = await sb.from("units").select("store_id").limit(1);
const storeId = unitStore[0].store_id;
const account = await loadEbayAccount(storeId, { username: "ikonikdeals2026" });
const token = await userTokenForAccount(account);
const market = marketplaceIdFromEnv();

const skus = sheetRows.map((r) => String(r.sku));
const units = [];
for (let i = 0; i < skus.length; i += 200) {
  const chunk = skus.slice(i, i + 200);
  const { data, error } = await sb
    .from("units")
    .select("sku, ask_cents, title, brand")
    .eq("store_id", storeId)
    .in("sku", chunk);
  if (error) throw error;
  units.push(...(data || []));
}
const unitBy = new Map(units.map((u) => [String(u.sku), u]));

const listedRows = [];
for (let i = 0; i < skus.length; i += 200) {
  const chunk = skus.slice(i, i + 200);
  const { data, error } = await sb
    .from("listings")
    .select("sku, listing_id, offer_id, status")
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

const plan = [];
let alreadyOk = 0;
let noLock = 0;
for (const row of sheetRows) {
  const sku = String(row.sku);
  const locked = sheetLockedCents(row);
  const base = sheetBaseCents(row);
  if (!(locked > 0)) {
    noLock += 1;
    continue;
  }
  const unit = unitBy.get(sku);
  const floorAsk = Math.round(Number(unit?.ask_cents) || 0);
  const live = liveBySku.get(sku);
  const listingId = String(live?.listing_id || "").replace(/\D/g, "");
  const offerId = live?.offer_id ? String(live.offer_id) : "";
  const floorOk = floorAsk === locked;
  if (floorOk && !live) {
    alreadyOk += 1;
    continue;
  }
  plan.push({
    sku,
    intent: row.intent,
    note: row.note || null,
    handwrittenNewCents: row.new_price_cents || null,
    sheetFloorCents: row.sheet_floor_cents || null,
    sheetRetailCents: row.sheet_retail_cents || null,
    baseCents: base,
    lockedCents: locked,
    floorAskCents: floorAsk || null,
    floorOk,
    listingId: listingId || null,
    offerId: offerId || null,
    title: unit?.title || null,
    brand: unit?.brand || null,
  });
}

const floorMismatches = plan.filter((p) => !p.floorOk);
writeFileSync(
  path.join(OUT, "plan.json"),
  JSON.stringify(
    {
      at: new Date().toISOString(),
      sheetRows: sheetRows.length,
      planCount: plan.length,
      alreadyOkFloorOnly: alreadyOk,
      noLock,
      floorMismatches: floorMismatches.length,
      sample: floorMismatches.slice(0, 20),
      sku12482: plan.find((p) => p.sku === "12482") || null,
      rows: plan,
    },
    null,
    2,
  ),
);
writeFileSync(
  path.join(OUT, "floor-mismatches.json"),
  JSON.stringify({ at: new Date().toISOString(), n: floorMismatches.length, rows: floorMismatches }, null, 2),
);

console.log(
  JSON.stringify(
    {
      phase: "plan",
      sheetRows: sheetRows.length,
      toFix: plan.length,
      floorMismatches: plan.filter((p) => !p.floorOk).length,
      alreadyOkFloorOnly: alreadyOk,
      sku12482: plan.find((p) => p.sku === "12482") || null,
    },
    null,
    2,
  ),
);

if (!APPLY) {
  console.log("Dry-run only. Re-run with --apply to write Floor + eBay.");
  process.exit(0);
}

async function syncFloor(sku, cents) {
  await sb.from("units").update({ ask_cents: cents }).eq("store_id", storeId).eq("sku", sku);
  await sb
    .from("ebay_drafts")
    .update({ price_cents: cents, updated_at: new Date().toISOString() })
    .eq("store_id", storeId)
    .eq("sku", sku);
}

const results = [];
let ok = 0;
let fail = 0;

// Floor first (always)
for (let i = 0; i < plan.length; i += 1) {
  const row = plan[i];
  try {
    if (!row.floorOk) {
      await syncFloor(row.sku, row.lockedCents);
      row.floorAskCents = row.lockedCents;
      row.floorOk = !!1;
    }
    results.push({ sku: row.sku, step: "floor", ok: 1, lockedCents: row.lockedCents });
    ok += 1;
  } catch (err) {
    results.push({
      sku: row.sku,
      step: "floor",
      ok: 0,
      error: String(err?.message || err).slice(0, 240),
    });
    fail += 1;
  }
  if ((i + 1) % 50 === 0 || i + 1 === plan.length) {
    writeFileSync(path.join(OUT, "apply-progress.json"), JSON.stringify({ ok, fail, results }));
    console.log(JSON.stringify({ phase: "floor", progress: i + 1, of: plan.length, ok, fail }));
  }
}

if (FLOOR_ONLY) {
  writeFileSync(
    path.join(OUT, "apply-summary.json"),
    JSON.stringify({ at: new Date().toISOString(), floorOnly: !!1, ok, fail, results }, null, 2),
  );
  console.log(JSON.stringify({ phase: "done_floor_only", ok, fail }));
  process.exit(fail ? 1 : 0);
}

// eBay Inventory bulk, then Trading fallback
const withOffer = plan.filter((p) => p.offerId);
const tradingOnly = plan.filter((p) => !p.offerId && p.listingId);

for (let i = 0; i < withOffer.length; i += BULK) {
  const chunk = withOffer.slice(i, i + BULK);
  let responses = [];
  try {
    const resp = await ebayFetchAccount(account, "POST", `/sell/inventory/v1/bulk_update_price_quantity`, {
      requests: chunk.map((row) => ({
        sku: row.sku,
        shipToLocationAvailability: { quantity: 1 },
        offers: [
          {
            offerId: row.offerId,
            availableQuantity: 1,
            price: { value: centsToEbayAmount(row.lockedCents), currency: "USD" },
          },
        ],
      })),
    });
    responses = resp?.responses || [];
  } catch (chunkErr) {
    for (const row of chunk) {
      try {
        if (row.listingId) {
          await reviseFixedPricePriceAndShipping(
            token,
            { itemId: row.listingId, price: row.lockedCents / 100 },
            account,
          );
          results.push({ sku: row.sku, step: "ebay_trading_fallback", ok: 1, lockedCents: row.lockedCents });
          ok += 1;
        } else {
          throw chunkErr;
        }
      } catch (err) {
        results.push({
          sku: row.sku,
          step: "ebay",
          ok: 0,
          error: String(err?.message || err).slice(0, 280),
        });
        fail += 1;
      }
      await sleep(120);
    }
    console.log(
      JSON.stringify({
        phase: "ebay_bulk_fallback",
        progress: Math.min(i + BULK, withOffer.length),
        of: withOffer.length,
        ok,
        fail,
      }),
    );
    await sleep(PACE_MS);
    continue;
  }

  for (let j = 0; j < chunk.length; j += 1) {
    const row = chunk[j];
    const resp = responses.find((r) => String(r.offerId) === row.offerId) || responses[j];
    const status = Number(resp?.statusCode || 0);
    if (status >= 200 && status < 300) {
      results.push({ sku: row.sku, step: "ebay_inventory", ok: 1, lockedCents: row.lockedCents });
      ok += 1;
      continue;
    }
    try {
      if (!row.listingId) throw new Error(JSON.stringify(resp?.errors || resp || { status }).slice(0, 200));
      await reviseFixedPricePriceAndShipping(
        token,
        { itemId: row.listingId, price: row.lockedCents / 100 },
        account,
      );
      results.push({ sku: row.sku, step: "ebay_trading_fallback", ok: 1, lockedCents: row.lockedCents });
      ok += 1;
    } catch (err) {
      results.push({
        sku: row.sku,
        step: "ebay",
        ok: 0,
        error: String(err?.message || err).slice(0, 280),
      });
      fail += 1;
    }
    await sleep(80);
  }
  writeFileSync(path.join(OUT, "apply-progress.json"), JSON.stringify({ ok, fail, results }));
  console.log(
    JSON.stringify({
      phase: "ebay_bulk",
      progress: Math.min(i + BULK, withOffer.length),
      of: withOffer.length,
      ok,
      fail,
    }),
  );
  await sleep(PACE_MS);
}

for (const row of tradingOnly) {
  try {
    await reviseFixedPricePriceAndShipping(
      token,
      { itemId: row.listingId, price: row.lockedCents / 100 },
      account,
    );
    results.push({ sku: row.sku, step: "ebay_trading", ok: 1, lockedCents: row.lockedCents });
    ok += 1;
  } catch (err) {
    results.push({
      sku: row.sku,
      step: "ebay_trading",
      ok: 0,
      error: String(err?.message || err).slice(0, 280),
    });
    fail += 1;
  }
  await sleep(150);
}

// Spot-check eBay for mismatches (sample + 12482)
const verifySkus = ["12482", ...plan.filter((p) => !p.floorOk).slice(0, 12).map((p) => p.sku)];
const verify = [];
for (const sku of [...new Set(verifySkus)]) {
  const row = plan.find((p) => p.sku === sku);
  if (!row) continue;
  try {
    const listed = await ebayFetchAccount(
      account,
      "GET",
      `/sell/inventory/v1/offer?sku=${encodeURIComponent(sku)}&marketplace_id=${market}&limit=20`,
    );
    const match =
      (listed.offers || []).find((o) => String(o.listing?.listingId || "") === String(row.listingId || "")) ||
      (listed.offers || []).find((o) => String(o.status || "").toUpperCase() === "PUBLISHED") ||
      (listed.offers || [])[0];
    const dollars = Number(match?.pricingSummary?.price?.value || 0);
    const listCents = dollars > 0 ? Math.round(dollars * 100) : null;
    const { data: u } = await sb.from("units").select("ask_cents").eq("store_id", storeId).eq("sku", sku).maybeSingle();
    verify.push({
      sku,
      lockedCents: row.lockedCents,
      floorAskCents: Math.round(Number(u?.ask_cents) || 0),
      ebayListCents: listCents,
      ok: listCents === row.lockedCents && Math.round(Number(u?.ask_cents) || 0) === row.lockedCents,
    });
  } catch (err) {
    verify.push({ sku, ok: 0, error: String(err?.message || err).slice(0, 180) });
  }
  await sleep(80);
}

const summary = {
  at: new Date().toISOString(),
  sheetRows: sheetRows.length,
  planned: plan.length,
  ok,
  fail,
  verify,
  whyPricesChanged: [
    "ebay-msrp-sale set list=retail/MSRP with amount-off markdown to handwritten sale",
    "ebay-plus9-all-99 then multiplied live eBay list (often retail), not sheet Floor/New",
    "ebay-price-sanity / reprice-ebay-msrp-discount / ship-bake bumps also ignore sheet",
    "No cron auto-reprice; agent one-shot sweeps + queued free-ship bumps overwrite asks",
  ],
};
writeFileSync(path.join(OUT, "apply-summary.json"), JSON.stringify(summary, null, 2));
writeFileSync(path.join(OUT, "apply-progress.json"), JSON.stringify({ ok, fail, results }));
console.log(JSON.stringify({ phase: "done", ok, fail, verify }, null, 2));
process.exit(fail ? 1 : 0);
