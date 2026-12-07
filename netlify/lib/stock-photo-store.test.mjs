import test from "node:test";
import assert from "node:assert/strict";
import { allowedStockHost, hashDistance } from "./stock-photo-store.mjs";

test("allowedStockHost accepts Amazon / Walmart / eBay catalog hosts", () => {
  assert.equal(allowedStockHost("m.media-amazon.com"), !!1);
  assert.equal(allowedStockHost("i5.walmartimages.com"), !!1);
  assert.equal(allowedStockHost("i.ebayimg.com"), !!1);
  assert.equal(allowedStockHost("random-seller.example.com"), !!0);
});

test("hashDistance counts differing bits", () => {
  assert.equal(hashDistance(0n, 0n), 0);
  assert.equal(hashDistance(0b1111n, 0b1100n), 2);
});
