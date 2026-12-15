import test from "node:test";
import assert from "node:assert/strict";
import { tradingConditionId } from "./ebay-trading.mjs";

test("tradingConditionId maps open-box / new-other for Seller Hub listings", () => {
  assert.equal(tradingConditionId("NEW"), "1000");
  assert.equal(tradingConditionId("NEW_OTHER"), "1500");
  assert.equal(tradingConditionId("USED_GOOD"), "3000");
  assert.equal(tradingConditionId("FOR_PARTS_OR_NOT_WORKING"), "7000");
});
