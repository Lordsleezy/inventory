import test from "node:test";
import assert from "node:assert/strict";
import { compQueryFromTitle } from "./enrich-quotes.mjs";

test("compQueryFromTitle strips packing noise and caps length", () => {
  const q = compQueryFromTitle(
    "Hot Sale Free Shipping High Quality Wholesale Dropship Stainless Steel Kitchen Tongs 9 Inch CJ",
  );
  assert.ok(q.length > 0);
  assert.doesNotMatch(q, /wholesale|dropship|shipping|quality/i);
  assert.ok(q.split(" ").length <= 8);
  assert.match(q, /Stainless/i);
});

test("compQueryFromTitle handles empty", () => {
  assert.equal(compQueryFromTitle(""), "");
  assert.equal(compQueryFromTitle(null), "");
});

test("compQueryFromTitle drops the CJ seller prefix", () => {
  const q = compQueryFromTitle('CIFbuy 2D Flat Last Supper Wall Decor, "" Wall Decor');
  assert.match(q, /Last Supper/i);
  assert.doesNotMatch(q, /CIFbuy/i);
});
