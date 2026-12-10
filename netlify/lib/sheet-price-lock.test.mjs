import assert from "node:assert/strict";
import test from "node:test";
import {
  sheetBaseCents,
  sheetLockedCents,
  shouldSkipSheetLockedSku,
  SHEET_LOCK_ENV,
} from "./sheet-price-lock.mjs";

test("12482 handwritten New fee-gross then +9% → $57.99", () => {
  const row = {
    sku: "12482",
    intent: "set_new",
    ok_mark: "||",
    new_price_cents: 4499,
    sheet_floor_cents: 6599,
    sheet_retail_cents: 7999,
    sheet_live_cents: 6599,
    target_cents: 4499,
  };
  assert.equal(sheetBaseCents(row), 5299);
  assert.equal(sheetLockedCents(row), 5799);
});

test("keep_live X mark uses target then +9%", () => {
  const row = {
    sku: "11169",
    intent: "keep_live",
    ok_mark: "X",
    target_cents: 7199,
    sheet_live_cents: 7199,
    sheet_floor_cents: 8199,
  };
  assert.equal(sheetBaseCents(row), 7199);
  assert.equal(sheetLockedCents(row), 7899);
});

test("remove rows have no lock price", () => {
  assert.equal(sheetLockedCents({ sku: "1", intent: "remove", remove: 1 }), null);
});

test("repricers skip sheet SKUs unless SHEET_LOCK_OK=1", () => {
  const set = new Set(["12482"]);
  assert.equal(shouldSkipSheetLockedSku("12482", { skuSet: set, env: {} }), !!1);
  assert.equal(shouldSkipSheetLockedSku("99999", { skuSet: set, env: {} }), !!0);
  assert.equal(
    shouldSkipSheetLockedSku("12482", { skuSet: set, env: { [SHEET_LOCK_ENV]: "1" } }),
    !!0,
  );
});
