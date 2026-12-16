import test from "node:test";
import assert from "node:assert/strict";
import {
  isDropshipSku,
  parseDropshipSku,
  normalizeTitle,
  dollarsToCents,
  parseMoneyToCents,
  stockFromCjRaw,
  effectiveCatalogStock,
  cjListStockState,
  decideEbayVariantStockPush,
} from "./types.mjs";
import { assertChannelAllowsDropship } from "./autopilot.mjs";

test("DS- SKU detection", () => {
  assert.equal(isDropshipSku("DS-00001"), true);
  assert.equal(isDropshipSku("ds-12"), true);
  assert.equal(isDropshipSku("DS-00001-Gold2-13"), true);
  assert.equal(isDropshipSku("11871"), false);
  assert.equal(isDropshipSku("DS-ABC"), false);
});

test("parseDropshipSku splits variation key", () => {
  assert.deepEqual(parseDropshipSku("DS-00001-Gold2-13"), {
    baseSku: "DS-00001",
    variationKey: "Gold2-13",
    raw: "DS-00001-Gold2-13",
  });
  assert.equal(parseDropshipSku("DS-00001").variationKey, null);
});

test("normalizeTitle collapses punctuation", () => {
  assert.equal(normalizeTitle("  Hello, WORLD!! "), "hello world");
});

test("dollarsToCents", () => {
  assert.equal(dollarsToCents("9.50"), 950);
  assert.equal(dollarsToCents(null), 0);
});

test("parseMoneyToCents handles CJ range strings", () => {
  assert.equal(parseMoneyToCents("2.86 -- 3.35"), 286);
  assert.equal(parseMoneyToCents("0.46-1.65"), 46);
  assert.equal(parseMoneyToCents("4.50"), 450);
  assert.equal(parseMoneyToCents(4.5), 450);
  assert.equal(parseMoneyToCents(""), 0);
});

test("stockFromCjRaw reads list warehouse inventory", () => {
  assert.equal(stockFromCjRaw({ warehouseInventoryNum: 91 }), 91);
  assert.equal(stockFromCjRaw({ totalVerifiedInventory: 12 }), 12);
  assert.equal(stockFromCjRaw({ warehouseInventoryNum: 0, totalVerifiedInventory: 5 }), 5);
  assert.equal(stockFromCjRaw({}), 0);
  assert.equal(stockFromCjRaw(null), 0);
});

test("effectiveCatalogStock prefers column then list raw", () => {
  assert.equal(effectiveCatalogStock(0, { warehouseInventoryNum: 220 }), 220);
  assert.equal(effectiveCatalogStock(18, { warehouseInventoryNum: 220 }), 18);
  assert.equal(effectiveCatalogStock(null, { warehouseInventoryNum: 3 }), 3);
});

test("cjListStockState distinguishes known zero from unknown", () => {
  assert.deepEqual(cjListStockState({ warehouseInventoryNum: 0 }), { qty: 0, known: true });
  assert.deepEqual(cjListStockState({}), { qty: null, known: false });
  assert.deepEqual(cjListStockState({ warehouseInventoryNum: 9 }), { qty: 9, known: true });
});

test("decideEbayVariantStockPush zeros eBay when list warehouse is 0", () => {
  const keep = decideEbayVariantStockPush({
    variants: [{ stockQty: 0, stockKnown: false }],
    catalogRaw: {},
  });
  assert.equal(keep.push, false);
  assert.equal(keep.reason, "cj_variant_stock_empty_kept_prior");

  const zero = decideEbayVariantStockPush({
    variants: [{ stockQty: 0, stockKnown: false }],
    catalogRaw: { warehouseInventoryNum: 0 },
  });
  assert.equal(zero.push, true);
  assert.equal(zero.forceZero, true);

  const known = decideEbayVariantStockPush({
    variants: [
      { stockQty: 0, stockKnown: true },
      { stockQty: 3, stockKnown: true },
    ],
    catalogRaw: {},
  });
  assert.equal(known.push, true);
  assert.equal(known.aggregateStock, 3);
});

test("Depop and Mercari hard-block DS- SKUs", () => {
  assert.throws(() => assertChannelAllowsDropship("depop", "DS-00001"), /dropship_blocked/);
  assert.throws(() => assertChannelAllowsDropship("mercari", "DS-00002"), /dropship_blocked/);
  assert.doesNotThrow(() => assertChannelAllowsDropship("ebay", "DS-00001"));
  assert.doesNotThrow(() => assertChannelAllowsDropship("depop", "11871"));
});
