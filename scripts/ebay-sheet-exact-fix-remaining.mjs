/**
 * Finish sheet-exact price fixes with Trading ReviseFixedPriceItem (price-only),
 * then re-verify every targeted sheet SKU.
 *
 *   node --experimental-strip-types scripts/ebay-sheet-exact-fix-remaining.mjs --apply
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { serviceClient } from "../netlify/lib/server.mjs";
import { loadEbayAccount, userTokenForAccount, ebayFetchAccount } from "../netlify/lib/ebay-accounts.mjs";
import { askWithEbayFeePassedThrough, centsToEbayAmount } from "../netlify/lib/ebay-msrp-sale.mjs";
import { getTradingItem, reviseTradingFixedPrice, endTradingItem } from "../netlify/lib/ebay-trading.mjs";

const APPLY = process.argv.includes("--apply");
const PACE_MS = 220;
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

function dollarsToCents(v) {
  const n = Number(v);
  if (!(n > 0)) return null;
  return Math.round(n * 100);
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
const token = await userTokenForAccount(account);

const skus = sheetRows.map((r) => String(r.sku));
const listedRows = [];
for (let i = 0; i < skus.length; i += 200) {
  const chunk = skus.slice(i, i + 200);
  const { data, error } = await sb
    .from("listings")
    .select("sku, listing_id, status")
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

const targets = [];
for (const row of sheetRows) {
  const expected = expectedBuyerCents(row);
  const live = liveBySku.get(String(row.sku));
  const listingId = String(live?.listing_id || "").replace(/\D/g, "");
  if (!(expected > 0) || !listingId) continue;
  if (!/listed|active|published/i.test(String(live?.status || ""))) continue;
  targets.push({ sku: String(row.sku), listingId, expected, intent: row.intent });
}

console.log(JSON.stringify({ phase: "start", targets: targets.length, apply: APPLY }, null, 2));

const stillWrong = [];
const alreadyOk = [];
for (let i = 0; i < targets.length; i += 1) {
  const t = targets[i];
  try {
    const item = await getTradingItem(token, t.listingId);
    const buyer = dollarsToCents(item.price);
    const row = { ...t, tradingBuyerCents: buyer, ok: buyer === t.expected };
    if (row.ok) alreadyOk.push(row);
    else stillWrong.push(row);
  } catch (err) {
    stillWrong.push({ ...t, ok: Boolean(0), error: err instanceof Error ? err.message : String(err) });
  }
  if ((i + 1) % 50 === 0 || i + 1 === targets.length) {
    console.log(JSON.stringify({ phase: "scan", progress: i + 1, of: targets.length, stillWrong: stillWrong.length, alreadyOk: alreadyOk.length }));
  }
  await sleep(100);
}

writeFileSync(
  path.join(OUT, "remaining-before.json"),
  JSON.stringify({ at: new Date().toISOString(), alreadyOk: alreadyOk.length, stillWrong: stillWrong.length, stillWrongRows: stillWrong }, null, 2),
);
console.log(JSON.stringify({ phase: "scan_done", alreadyOk: alreadyOk.length, stillWrong: stillWrong.length, sample: stillWrong.slice(0, 10) }, null, 2));

if (!APPLY) {
  console.log("Dry-run. Pass --apply to revise remaining.");
  process.exit(0);
}

const results = [];
let ok = 0;
let fail = 0;
for (let i = 0; i < stillWrong.length; i += 1) {
  const m = stillWrong[i];
  try {
    const amount = centsToEbayAmount(m.expected);
    await reviseTradingFixedPrice(token, { itemId: m.listingId, price: Number(amount) }, account);
    await sb.from("units").update({ ask_cents: m.expected }).eq("store_id", storeId).eq("sku", m.sku);
    results.push({ step: "trading_revise", sku: m.sku, listingId: m.listingId, from: m.tradingBuyerCents, to: m.expected, ok: Boolean(1) });
    ok += 1;
  } catch (err) {
    results.push({
      step: "trading_revise",
      sku: m.sku,
      listingId: m.listingId,
      ok: Boolean(0),
      error: err instanceof Error ? err.message : String(err),
    });
    fail += 1;
  }
  if ((i + 1) % 25 === 0 || i + 1 === stillWrong.length) {
    console.log(JSON.stringify({ phase: "revise", progress: i + 1, of: stillWrong.length, ok, fail }));
    writeFileSync(path.join(OUT, "remaining-progress.json"), JSON.stringify({ ok, fail, results }));
  }
  await sleep(PACE_MS);
}

// DNS removes (idempotent)
for (const r of sheetRows.filter((row) => row.remove || row.intent === "remove")) {
  const live = liveBySku.get(String(r.sku));
  const listingId = String(live?.listing_id || "").replace(/\D/g, "") || null;
  try {
    const { data: unit } = await sb.from("units").select("listing_specs").eq("store_id", storeId).eq("sku", r.sku).maybeSingle();
    const specs = { ...(unit?.listing_specs || {}), do_not_list: Boolean(1) };
    await sb
      .from("units")
      .update({ condition: "Defective", listing_specs: specs, show_on_website: Boolean(0), is_stocked: Boolean(0) })
      .eq("store_id", storeId)
      .eq("sku", r.sku);
    if (listingId && /listed|active|published/i.test(String(live?.status || ""))) {
      try {
        await ebayFetchAccount(
          account,
          "POST",
          `/sell/inventory/v1/offer/withdraw_by_sku?sku=${encodeURIComponent(r.sku)}&marketplace_id=EBAY_US`,
          { listingId },
        );
      } catch {
        try {
          await endTradingItem(token, listingId, "NotAvailable", account);
        } catch (endErr) {
          results.push({ step: "end_remove", sku: r.sku, ok: Boolean(0), error: endErr instanceof Error ? endErr.message : String(endErr) });
        }
      }
    }
    results.push({ step: "floor_remove_dns", sku: r.sku, ok: Boolean(1) });
    ok += 1;
  } catch (err) {
    results.push({ step: "floor_remove_dns", sku: r.sku, ok: Boolean(0), error: err instanceof Error ? err.message : String(err) });
    fail += 1;
  }
}

await sleep(2500);
const post = [];
for (let i = 0; i < targets.length; i += 1) {
  const t = targets[i];
  try {
    const item = await getTradingItem(token, t.listingId);
    const buyer = dollarsToCents(item.price);
    post.push({ ...t, tradingBuyerCents: buyer, ok: buyer === t.expected });
  } catch (err) {
    post.push({ ...t, ok: Boolean(0), error: err instanceof Error ? err.message : String(err) });
  }
  if ((i + 1) % 50 === 0 || i + 1 === targets.length) {
    console.log(JSON.stringify({ phase: "post_verify", progress: i + 1, of: targets.length, mismatches: post.filter((p) => !p.ok).length }));
  }
  await sleep(100);
}

const summary = {
  at: new Date().toISOString(),
  targets: targets.length,
  beforeOk: alreadyOk.length,
  beforeWrong: stillWrong.length,
  reviseOk: ok,
  reviseFail: fail,
  afterOk: post.filter((p) => p.ok).length,
  afterWrong: post.filter((p) => !p.ok).length,
  remaining: post.filter((p) => !p.ok),
};

writeFileSync(path.join(OUT, "remaining-summary.json"), JSON.stringify({ summary, results, post }, null, 2));
console.log(JSON.stringify({ done: Boolean(1), summary: { ...summary, remaining: summary.remaining.slice(0, 20) } }, null, 2));
process.exit(summary.afterWrong || fail ? 1 : 0);
