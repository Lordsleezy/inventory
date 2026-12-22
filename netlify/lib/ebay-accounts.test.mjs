import test from "node:test";
import assert from "node:assert/strict";
import { ebayRefreshNeedsReconnect } from "./ebay-accounts.mjs";

test("a rejected eBay refresh token needs a new login", () => {
  assert.equal(
    ebayRefreshNeedsReconnect("the provided authorization refresh token is invalid or was issued to another client"),
    true,
  );
  assert.equal(
    ebayRefreshNeedsReconnect("fulfillment: the provided authorization refresh token is invalid or was issued to another client"),
    true,
  );
  assert.equal(ebayRefreshNeedsReconnect("invalid_grant"), true);
  assert.equal(ebayRefreshNeedsReconnect("ebay_needs_reconnect"), true);
});

test("a temporary eBay refresh failure does not force reconnect", () => {
  assert.equal(ebayRefreshNeedsReconnect("fetch failed"), false);
  assert.equal(ebayRefreshNeedsReconnect("ebay_refresh_failed"), false);
  assert.equal(ebayRefreshNeedsReconnect(""), false);
});
