import test from "node:test";
import assert from "node:assert/strict";
import { tradingConditionId, tradingConditionDescriptorsXml } from "./ebay-trading.mjs";

test("tradingConditionId maps open-box / new-other for Seller Hub listings", () => {
  assert.equal(tradingConditionId("NEW"), "1000");
  assert.equal(tradingConditionId("NEW_OTHER"), "1500");
  assert.equal(tradingConditionId("USED_GOOD"), "3000");
  assert.equal(tradingConditionId("FOR_PARTS_OR_NOT_WORKING"), "7000");
});

test("tradingConditionDescriptorsXml emits Card Condition for Ungraded trading cards", () => {
  const xml = tradingConditionDescriptorsXml([{ name: "40001", values: ["400011"] }]);
  assert.match(xml, /<ConditionDescriptor><Name>40001<\/Name><Value>400011<\/Value><\/ConditionDescriptor>/);
  assert.equal(tradingConditionDescriptorsXml([]), "");
  assert.equal(tradingConditionDescriptorsXml(null), "");
});
