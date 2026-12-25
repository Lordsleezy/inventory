import test from "node:test";
import assert from "node:assert/strict";
import { fulfillmentPathFromHref } from "./marketplace-tracking.mjs";

test("fulfillment hrefs resolve to the eBay fulfillment path", () => {
  assert.equal(
    fulfillmentPathFromHref("https://api.ebay.com/sell/fulfillment/v1/order/06-15581-51556/shipping_fulfillment/SF1"),
    "/sell/fulfillment/v1/order/06-15581-51556/shipping_fulfillment/SF1",
  );
  assert.equal(
    fulfillmentPathFromHref("/sell/fulfillment/v1/order/06-15581-51556/shipping_fulfillment/SF1"),
    "/sell/fulfillment/v1/order/06-15581-51556/shipping_fulfillment/SF1",
  );
  assert.equal(fulfillmentPathFromHref("https://example.com/sell/fulfillment/v1/order/1"), null);
  assert.equal(fulfillmentPathFromHref(""), null);
});
