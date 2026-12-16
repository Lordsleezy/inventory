import assert from "node:assert/strict";
import test from "node:test";
import { summarizeCjVidStock, pickCredibleLogistic } from "./cj-stock.mjs";

test("summarizeCjVidStock empty is known zero US", () => {
  const s = summarizeCjVidStock([]);
  assert.equal(s.usQty, 0);
  assert.equal(s.sellableUs, false);
  assert.equal(s.known, false);
});

test("summarizeCjVidStock US cjInventoryNum counts sellable", () => {
  const s = summarizeCjVidStock([
    {
      countryCode: "US",
      areaId: "hub-1",
      areaEn: "Arcadia",
      cjInventoryNum: 4,
      totalInventoryNum: 4,
      stock: [{ inventory: 4, factoryInventory: 0 }],
    },
  ]);
  assert.equal(s.usQty, 4);
  assert.equal(s.sellableUs, true);
  assert.equal(s.known, true);
  assert.equal(s.usWarehouses[0].areaId, "hub-1");
});

test("summarizeCjVidStock ignores China factory as US sellable", () => {
  const s = summarizeCjVidStock([
    {
      countryCode: "US",
      cjInventoryNum: 0,
      totalInventoryNum: 14000,
      stock: [{ inventory: 0, factoryInventory: 0 }],
    },
    {
      countryCode: "CN",
      areaEn: "Jinfeng-2",
      factoryInventoryNum: 14000,
      cjInventoryNum: 0,
      stock: [{ inventory: 0, factoryInventory: 14000 }],
    },
  ]);
  assert.equal(s.usQty, 0);
  assert.equal(s.sellableUs, false);
  assert.equal(s.cnFactoryQty, 14000);
  assert.equal(s.cnQty, 14000);
  assert.equal(s.known, true);
});

test("pickCredibleLogistic prefers Jewel over VIP pennies", () => {
  const pick = pickCredibleLogistic([
    { method: "USPS+VIP", cents: 19 },
    { method: "Jewel Shipping+", cents: 593 },
    { method: "CJPacket Ordinary", cents: 420 },
  ]);
  assert.equal(pick.method, "Jewel Shipping+");
});
