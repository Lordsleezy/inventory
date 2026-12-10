/**
 * Handwritten eBay price-sheet lock.
 *
 * Source of truth: ops/ebay-sheet-plus9-lock/sheet-truth-v3.json
 * (digitized from eBay_prices_738b).
 *
 * Locked buyer ask = sheet base × 1.09, rounded up to .99.
 *   set_new (|| + New): fee-gross handwritten New, then ×1.09
 *   keep_live (X / OK brace): sheet live/target, then ×1.09
 *   remove: no lock price (withdraw / do-not-list)
 *
 * Repricers must skip sheet SKUs unless SHEET_LOCK_OK=1.
 */
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { askWithEbayFeePassedThrough } from "./ebay-msrp-sale.mjs";
import { roundUpEnding } from "./ebay-price.mjs";

export const SHEET_PLUS9 = 1.09;
export const SHEET_ENDING = 99;
export const SHEET_LOCK_ENV = "SHEET_LOCK_OK";

const DEFAULT_TRUTH = path.join("ops", "ebay-sheet-plus9-lock", "sheet-truth-v3.json");

export function loadSheetTruth(truthPath = DEFAULT_TRUTH, { required = !!1 } = {}) {
  const p = truthPath || DEFAULT_TRUTH;
  if (!existsSync(p)) {
    if (!required) return { path: p, rows: [], bySku: new Map() };
    throw new Error(`sheet truth missing: ${p}`);
  }
  const raw = JSON.parse(readFileSync(p, "utf8"));
  const rows = Array.isArray(raw?.rows) ? raw.rows : [];
  return { path: p, rows, bySku: new Map(rows.map((r) => [String(r.sku), r])) };
}

/** Fee-gross New for ||, else keep-live target. Null for remove / unusable. */
export function sheetBaseCents(row) {
  if (!row || row.remove || row.intent === "remove") return null;
  if (row.intent === "set_new" && Number(row.new_price_cents) > 0) {
    return askWithEbayFeePassedThrough(row.new_price_cents);
  }
  const keep = row.target_cents || row.sheet_live_cents || row.sheet_floor_cents;
  if (Number(keep) > 0) return Math.round(Number(keep));
  return null;
}

/** Final locked ask: sheet base × 1.09 → .99. */
export function sheetLockedCents(row) {
  const base = sheetBaseCents(row);
  if (!(base > 0)) return null;
  return roundUpEnding(Math.round(base * SHEET_PLUS9), SHEET_ENDING);
}

export function sheetSkuSet(truth = null) {
  // Soft-load for guards so missing ops file never breaks unrelated jobs.
  const t = truth || loadSheetTruth(DEFAULT_TRUTH, { required: !!0 });
  return new Set((t.rows || []).map((r) => String(r.sku)));
}

export function isSheetLockedSku(sku, skuSet = null) {
  const set = skuSet || sheetSkuSet();
  return set.has(String(sku));
}

/** Override flag present: reprice scripts may touch a sheet SKU. */
export function sheetLockOverrideAllowed(env = process.env) {
  return String(env?.[SHEET_LOCK_ENV] || "") === "1";
}

/**
 * Skip helper for bulk repricers. Returns !!1 when this SKU must be left alone.
 */
export function shouldSkipSheetLockedSku(sku, { skuSet = null, env = process.env } = {}) {
  if (!isSheetLockedSku(sku, skuSet)) return !!0;
  return !sheetLockOverrideAllowed(env);
}
