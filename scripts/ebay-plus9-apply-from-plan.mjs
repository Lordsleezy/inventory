/**
 * Apply +9% from ops/ebay-plus9-all-99/plan.json, then Trading-only leftovers.
 *   node --experimental-strip-types scripts/ebay-plus9-apply-from-plan.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { serviceClient } from "../netlify/lib/server.mjs";
import { loadEbayAccount, ebayFetchAccount, userTokenForAccount } from "../netlify/lib/ebay-accounts.mjs";
import { roundUpEnding } from "../netlify/lib/ebay-price.mjs";
import { reviseFixedPricePriceAndShipping } from "../netlify/lib/ebay-trading.mjs";
import planFile from "../ops/ebay-plus9-all-99/plan.json" with { type: "json" };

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

const inventoryRows = planFile.plan.filter((p) => p.offerId && p.toCents);
const plannedSkus = new Set(inventoryRows.map((p) => String(p.sku)));

const { data: listed } = await sb
  .from("listings")
  .select("sku, listing_id, offer_id")
  .eq("store_id", storeId)
  .eq("channel", "ebay")
  .eq("status", "listed");
const missing = (listed || []).filter((r) => !plannedSkus.has(String(r.sku)));
const { data: units } = await sb
  .from("units")
  .select("sku, ask_cents")
  .eq("store_id", storeId)
  .in(
    "sku",
    missing.map((r) => String(r.sku)),
  );
const askBy = new Map((units || []).map((u) => [String(u.sku), Math.round(Number(u.ask_cents) || 0)]));

const tradingRows = [];
for (const row of missing) {
  const listingId = String(row.listing_id || "").replace(/\D/g, "");
  const liveCents = askBy.get(String(row.sku)) || 0;
  if (!(liveCents > 0) || !listingId) continue;
  const toCents = roundUpEnding(Math.round(liveCents * PCT), ENDING);
  if (toCents === liveCents) continue;
  tradingRows.push({
    sku: String(row.sku),
    listingId,
    offerId: row.offer_id ? String(row.offer_id) : "",
    qty: 1,
    fromCents: liveCents,
    toCents,
    deltaCents: toCents - liveCents,
    via: "trading",
  });
}

console.log(JSON.stringify({ inventory: inventoryRows.length, trading: tradingRows.length }, null, 2));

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
    await syncFloor(row);
    results.push({ ...row, ok: 1, via: "bulk1" });
    ok += 1;
  } catch (bulkErr) {
    if (!row.listingId) throw bulkErr;
    await applyTrading(row);
  }
}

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
  } catch {
    for (const row of chunk) {
      try {
        await applyOne(row);
      } catch (err) {
        results.push({ ...row, ok: 0, error: String(err?.message || err).slice(0, 300) });
        fail += 1;
      }
      await sleep(120);
    }
    console.log(
      JSON.stringify({
        phase: "apply-inventory",
        progress: Math.min(i + BULK, inventoryRows.length),
        of: inventoryRows.length,
        ok,
        fail,
        via: "fallback",
      }),
    );
    await sleep(250);
    continue;
  }

  const byOffer = new Map(responses.filter((r) => r.offerId).map((r) => [String(r.offerId), r]));
  const bySku = new Map(responses.filter((r) => r.sku).map((r) => [String(r.sku), r]));
  for (const row of chunk) {
    const r = byOffer.get(row.offerId) || bySku.get(row.sku);
    const status = Number(r?.statusCode || r?.status || 0);
    if (status >= 200 && status < 300) {
      await syncFloor(row);
      results.push({ ...row, ok: 1, via: "bulk" });
      ok += 1;
    } else {
      try {
        await applyOne(row);
      } catch (err) {
        results.push({ ...row, ok: 0, error: String(r?.errors?.[0]?.message || err?.message || err).slice(0, 300) });
        fail += 1;
      }
      await sleep(80);
    }
  }
  console.log(
    JSON.stringify({
      phase: "apply-inventory",
      progress: Math.min(i + BULK, inventoryRows.length),
      of: inventoryRows.length,
      ok,
      fail,
    }),
  );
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
  JSON.stringify(
    { at: new Date().toISOString(), ok, fail, inventory: inventoryRows.length, trading: tradingRows.length, results },
    null,
    2,
  ) + "\n",
);
console.log(JSON.stringify({ phase: "done", ok, fail, inventory: inventoryRows.length, trading: tradingRows.length }, null, 2));
