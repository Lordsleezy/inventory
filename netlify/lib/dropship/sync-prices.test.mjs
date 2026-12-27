import test from "node:test";
import assert from "node:assert/strict";
import { ebayQuantityTargets } from "./sync-prices.mjs";
import { resolveCjVariantFromEbaySku } from "./cj-variants.mjs";

test("single dropship listing pushes the parent eBay SKU, not CJ variant SKUs", () => {
  const targets = ebayQuantityTargets(
    { sku: "DS-00003", ebay_offer_id: "offer-1" },
    {
      isVariation: false,
      inventoryItemGroupKey: null,
      variants: [
        { ebaySku: "DS-00003-Green-1pcs", stockQty: 0 },
        { ebaySku: "DS-00003-Green-3pcs", stockQty: 6 },
      ],
    },
  );
  assert.deepEqual(targets, [{ ebaySku: "DS-00003", offerId: "offer-1", stockQty: 5 }]);
});

test("variation dropship listing pushes each published variant SKU", () => {
  const targets = ebayQuantityTargets(
    { sku: "DS-00004", ebay_offer_id: "offer-a" },
    {
      isVariation: true,
      inventoryItemGroupKey: "DS00004",
      variants: [
        { ebaySku: "DS-00004-Black-7", offerId: "offer-a", stockQty: 2 },
        { ebaySku: "DS-00004-Gold-8", offerId: "offer-b", stockQty: 5 },
      ],
    },
  );
  assert.equal(targets.length, 2);
  assert.equal(targets[0].ebaySku, "DS-00004-Black-7");
  assert.equal(targets[1].stockQty, 5);
});

test("parent DS sku fulfills from an in-stock CJ variant", () => {
  const meta = {
    variants: [
      { ebaySku: "DS-00003", cjVid: "vid-empty", stockQty: 0 },
      { ebaySku: "DS-00003", cjVid: "vid-stock", stockQty: 6 },
    ],
  };
  assert.equal(resolveCjVariantFromEbaySku("DS-00003", meta).cjVid, "vid-stock");
});

test("eBay dropship quantities follow CJ stock up to five units per SKU", () => {
  const targets = ebayQuantityTargets(
    { sku: "DS-00005" },
    {
      isVariation: true,
      variants: [
        { ebaySku: "A", stockQty: 0 },
        { ebaySku: "B", stockQty: 3 },
        { ebaySku: "C", stockQty: 1998 },
      ],
    },
  );
  assert.deepEqual(targets.map((t) => t.stockQty), [0, 3, 5]);
  const empty = ebayQuantityTargets(
    { sku: "DS-00006" },
    { variants: [{ ebaySku: "DS-00006", stockQty: 0 }] },
  );
  assert.equal(empty[0].stockQty, 0);
});
