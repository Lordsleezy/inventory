/**
 * Add $3.00 to Floor ask for every headphone / speaker with a positive ask.
 * Syncs live eBay offers the same way as plus9.
 *
 *   node --experimental-strip-types scripts/bump-headphones-speakers-plus3.mjs
 *   node --experimental-strip-types scripts/bump-headphones-speakers-plus3.mjs --apply
 *
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { serviceClient } from "../netlify/lib/server.mjs";
import { loadEbayAccount, ebayFetchAccount, userTokenForAccount } from "../netlify/lib/ebay-accounts.mjs";
import { reviseFixedPricePriceAndShipping } from "../netlify/lib/ebay-trading.mjs";
import { isHeadphoneOrSpeaker } from "../netlify/lib/audio-gear.mjs";

const APPLY = process.argv.includes("--apply");
const BUMP_CENTS = 300;
const BULK = 20;
const OUT = path.join("ops", "headphones-speakers-plus3");
mkdirSync(OUT, { recursive: Boolean(1) }); // pragma: allowlist secret
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sb = serviceClient();
const storeId = (await sb.from("stores").select("id").limit(1)).data[0].id;

async function loadUnits() {
  const out = [];
  let from = 0;
  for (;;) {
    const { data, error } = await sb
      .from("units")
      .select("sku,title,brand,ask_cents,state,category,internal_category,model,listed_on")
      .eq("store_id", storeId)
      .in("state", ["available", "reserved", "listed", "delisted"])
      .range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
    from += 1000;
  }
  return out;
}

const units = await loadUnits();
const plan = [];
  let skippedNoAsk = 0;
for (const unit of units) {
  if (!isHeadphoneOrSpeaker(unit)) continue;
  const fromCents = Math.round(Number(unit.ask_cents) || 0);
  if (!(fromCents > 0)) {
    skippedNoAsk += 1;
    continue;
  }
  const toCents = fromCents + BUMP_CENTS;
  plan.push({
    sku: String(unit.sku),
    title: unit.title || "",
    brand: unit.brand || "",
    fromCents,
    toCents,
    listedOn: unit.listed_on || [],
  });
}

const skus = plan.map((p) => p.sku);
const listedRows = [];
for (let i = 0; i < skus.length; i += 200) {
  const chunk = skus.slice(i, i + 200);
  const { data, error } = await sb
    .from("listings")
    .select("sku, listing_id, offer_id, status")
    .eq("store_id", storeId)
    .eq("channel", "ebay")
    .eq("status", "listed")
    .in("sku", chunk);
  if (error) throw error;
  listedRows.push(...(data || []));
}
const liveBySku = new Map(listedRows.map((r) => [String(r.sku), r]));
for (const row of plan) {
  const live = liveBySku.get(row.sku);
  row.listingId = live?.listing_id ? String(live.listing_id).replace(/\D/g, "") : null;
  row.offerId = live?.offer_id ? String(live.offer_id) : null;
  row.ebayListed = Boolean(live);
}

writeFileSync(
  path.join(OUT, "plan.json"),
  JSON.stringify(
    {
      at: new Date().toISOString(),
      bumpCents: BUMP_CENTS,
      n: plan.length,
      ebayListed: plan.filter((p) => p.ebayListed).length,
      skippedNoAsk,
      sample: plan.slice(0, 25),
      rows: plan,
    },
    null,
    2,
  ) + "\n",
);

console.log(
  JSON.stringify(
    {
      phase: "plan",
      n: plan.length,
      ebayListed: plan.filter((p) => p.ebayListed).length,
      skippedNoAsk,
      sample: plan.slice(0, 8),
    },
    null,
    2,
  ),
);

if (!APPLY) {
  console.log("Dry-run only. Re-run with --apply.");
  process.exit(0);
}

const account = await loadEbayAccount(storeId, { username: "ikonikdeals2026" });
const token = await userTokenForAccount(account);
const results = [];
let ok = 0;
let fail = 0;

async function syncFloor(sku, cents) {
  await sb.from("units").update({ ask_cents: cents }).eq("store_id", storeId).eq("sku", sku);
  await sb
    .from("ebay_drafts")
    .update({ price_cents: cents, updated_at: new Date().toISOString() })
    .eq("store_id", storeId)
    .eq("sku", sku);
}

for (const row of plan) {
  try {
    await syncFloor(row.sku, row.toCents);
    results.push({ sku: row.sku, step: "floor", ok: 1, fromCents: row.fromCents, toCents: row.toCents });
    ok += 1;
  } catch (err) {
    results.push({ sku: row.sku, step: "floor", ok: 0, error: String(err?.message || err).slice(0, 200) });
    fail += 1;
  }
}
console.log(JSON.stringify({ phase: "floor_done", ok, fail }));

const withOffer = plan.filter((p) => p.offerId);
const tradingOnly = plan.filter((p) => !p.offerId && p.listingId);

for (let i = 0; i < withOffer.length; i += BULK) {
  const chunk = withOffer.slice(i, i + BULK);
  try {
    const resp = await ebayFetchAccount(account, "POST", `/sell/inventory/v1/bulk_update_price_quantity`, {
      requests: chunk.map((row) => ({
        sku: row.sku,
        shipToLocationAvailability: { quantity: 1 },
        offers: [
          {
            offerId: row.offerId,
            availableQuantity: 1,
            price: { value: (row.toCents / 100).toFixed(2), currency: "USD" },
          },
        ],
      })),
    });
    const responses = resp?.responses || [];
    for (let j = 0; j < chunk.length; j += 1) {
      const row = chunk[j];
      const r = responses.find((x) => String(x.offerId) === row.offerId) || responses[j];
      const status = Number(r?.statusCode || 0);
      if (status >= 200 && status < 300) {
        results.push({ sku: row.sku, step: "ebay_inventory", ok: 1, toCents: row.toCents });
        ok += 1;
        continue;
      }
      try {
        if (!row.listingId) throw new Error(JSON.stringify(r?.errors || r).slice(0, 180));
        await reviseFixedPricePriceAndShipping(token, { itemId: row.listingId, price: row.toCents / 100 }, account);
        results.push({ sku: row.sku, step: "ebay_trading_fallback", ok: 1, toCents: row.toCents });
        ok += 1;
      } catch (err) {
        results.push({ sku: row.sku, step: "ebay", ok: 0, error: String(err?.message || err).slice(0, 220) });
        fail += 1;
      }
    }
  } catch (chunkErr) {
    for (const row of chunk) {
      try {
        if (!row.listingId) throw chunkErr;
        await reviseFixedPricePriceAndShipping(token, { itemId: row.listingId, price: row.toCents / 100 }, account);
        results.push({ sku: row.sku, step: "ebay_trading_fallback", ok: 1, toCents: row.toCents });
        ok += 1;
      } catch (err) {
        results.push({ sku: row.sku, step: "ebay", ok: 0, error: String(err?.message || err).slice(0, 220) });
        fail += 1;
      }
      await sleep(120);
    }
  }
  console.log(JSON.stringify({ phase: "ebay_bulk", progress: Math.min(i + BULK, withOffer.length), of: withOffer.length, ok, fail }));
  await sleep(250);
}

for (const row of tradingOnly) {
  try {
    await reviseFixedPricePriceAndShipping(token, { itemId: row.listingId, price: row.toCents / 100 }, account);
    results.push({ sku: row.sku, step: "ebay_trading", ok: 1, toCents: row.toCents });
    ok += 1;
  } catch (err) {
    results.push({ sku: row.sku, step: "ebay_trading", ok: 0, error: String(err?.message || err).slice(0, 220) });
    fail += 1;
  }
  await sleep(150);
}

const summary = {
  at: new Date().toISOString(),
  bumpCents: BUMP_CENTS,
  planned: plan.length,
  ok,
  fail,
  skippedNoAsk,
  sampleOk: results.filter((r) => r.ok).slice(0, 10),
  fails: results.filter((r) => !r.ok),
};
writeFileSync(path.join(OUT, "apply-summary.json"), JSON.stringify(summary, null, 2) + "\n");
writeFileSync(path.join(OUT, "apply-progress.json"), JSON.stringify({ ok, fail, results }, null, 2) + "\n");
console.log(JSON.stringify({ phase: "done", ok, fail, fails: summary.fails.slice(0, 8) }, null, 2));
process.exit(fail ? 1 : 0);
