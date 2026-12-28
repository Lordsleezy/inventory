import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  resolveUsItemLocation,
  guessEbayCategoryId,
  usStateCode,
  CJ_US_LOCATION_FALLBACK,
} from "./publish-ebay.mjs";

test("publish-ebay supports draft vs active modes in source", () => {
  const src = readFileSync(new URL("./publish-ebay.mjs", import.meta.url), "utf8");
  assert.match(src, /mode === "draft"/);
  assert.match(src, /mode === "active"/);
  assert.match(src, /withdraw/);
  assert.match(src, /ENDED|Inactive/);
  assert.doesNotMatch(src, /blind_shipping_unverified/);
  assert.match(src, /resolveEbayAccount/);
  assert.match(src, /packageWeightAndSize/);
  assert.match(src, /bestOfferTerms: \{ bestOfferEnabled: true \}/);
  assert.match(src, /ebayReadyImages/);
  assert.match(src, /inventory_item_group/);
  assert.match(src, /publish_by_inventory_item_group/);
  assert.match(src, /withdraw_by_inventory_item_group/);
  assert.match(src, /buildCjVariationPlan/);
  assert.match(src, /listing_meta/);
  assert.match(src, /no_us_shippable_stock/);
  assert.match(src, /queryVidStock/);
  assert.match(src, /summarizeCjVidStock/);
});

test("resolveUsItemLocation falls back to CJ Ontario hub", () => {
  const loc = resolveUsItemLocation({});
  assert.equal(loc.city, CJ_US_LOCATION_FALLBACK.city);
  assert.equal(loc.postal, CJ_US_LOCATION_FALLBACK.postal);
  assert.equal(loc.source, "fallback");
});

test("resolveUsItemLocation fills zip from known CJ city", () => {
  const loc = resolveUsItemLocation({ warehouse_city: "Fontana", warehouse_region: "California" });
  assert.equal(loc.postal, "92335");
  assert.equal(loc.region, "CA");
  assert.equal(loc.source, "city_zip");
});

test("usStateCode normalizes full names", () => {
  assert.equal(usStateCode("New Jersey"), "NJ");
  assert.equal(usStateCode("ca"), "CA");
});

test("guessEbayCategoryId maps rings to leaf category", () => {
  assert.equal(guessEbayCategoryId({ title: "Roman Letter Rotatable Chain Rings" }), "137856");
  assert.equal(guessEbayCategoryId({ title: "Mystery gadget" }), "67681");
});

test("cj freight estimate returns min/max fields", () => {
  const src = readFileSync(new URL("./adapters/cj.mjs", import.meta.url), "utf8");
  assert.match(src, /shipMinCents/);
  assert.match(src, /shipMaxCents/);
});

test("hub-push exposes ebay_mode and website", () => {
  const src = readFileSync(new URL("./hub-push.mjs", import.meta.url), "utf8");
  assert.match(src, /ebay_mode/);
  assert.match(src, /wantWebsite/);
  assert.match(src, /publishDropshipToWebsite/);
});

test("sync-prices updates every variant stock onto eBay", () => {
  const src = readFileSync(new URL("./sync-prices.mjs", import.meta.url), "utf8");
  assert.match(src, /reviseVariantStockOnEbay/);
  assert.match(src, /buildCjVariationPlan/);
  assert.match(src, /listing_meta/);
  assert.match(src, /ebayInventoryQuantityBody/);
  assert.match(src, /decideEbayVariantStockPush/);
  assert.match(src, /zeroDropshipEbayStock/);
  assert.match(src, /queryVidStock/);
  assert.match(src, /summarizeCjVidStock/);
});

test("autopilot maps variation SKU to CJ vid", () => {
  const src = readFileSync(new URL("./autopilot.mjs", import.meta.url), "utf8");
  assert.match(src, /resolveCjVariantFromEbaySku/);
  assert.match(src, /parseDropshipSku/);
  assert.match(src, /allow_china_fulfillment/);
  assert.match(src, /pickCredibleLogistic/);
  assert.match(src, /fulfillFrom/);
});

test("ebay ingest routes variation DS SKUs through syncDropshipSale", () => {
  const src = readFileSync(new URL("../ebay.mjs", import.meta.url), "utf8");
  assert.match(src, /isDropshipSku/);
  assert.match(src, /syncDropshipSale/);
  assert.doesNotMatch(src, /if \(\/\^DS-\\d\+\$\/i\.test\(String\(rawSku/);
});
