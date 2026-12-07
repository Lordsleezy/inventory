import assert from "node:assert/strict";
import test from "node:test";
import {
  isElec31Cost,
  planMsrpDiscountReprice,
  profitAfterFreeShip,
  retailCentsForReprice,
  shipCoverCents,
} from "./reprice-ebay-msrp-discount.mjs";

test("elec31 cost buckets headphones speakers power banks wifi", () => {
  assert.equal(isElec31Cost({ title: "Sony WH-1000XM5 Headphones" }), true); // pragma: allowlist secret
  assert.equal(isElec31Cost({ title: "JBL Portable Bluetooth Speaker" }), true); // pragma: allowlist secret
  assert.equal(isElec31Cost({ title: "Anker Power Bank 20000mAh" }), true); // pragma: allowlist secret
  assert.equal(isElec31Cost({ title: "Netgear Orbi Wi-Fi 6 Mesh" }), true); // pragma: allowlist secret
  assert.equal(isElec31Cost({ title: "Gourmia Air Fryer 8 qt" }), false); // pragma: allowlist secret
});

test("retail prefers highest credible MSRP/retail field", () => {
  assert.equal(
    retailCentsForReprice({
      msrp_cents: 10000,
      listing_specs: { manifest_unit_retail_cents: 12000, retail_cents: 9000 },
    }),
    12000,
  );
});

test("ship cover is at least $5 and uses dim-weight fallback when present", () => {
  assert.equal(shipCoverCents({}), 500);
  assert.ok(
    shipCoverCents({
      package_length_in: 12,
      package_width_in: 14,
      package_height_in: 18,
      package_weight_lb: 4,
    }) >= 2000,
  );
});

test("thin MSRP ask deepens toward 30% off while staying profitable", () => {
  const plan = planMsrpDiscountReprice({
    title: "Sony WH-1000XM5 Wireless Headphones",
    ask_cents: 37199,
    msrp_cents: 39999,
    package_length_in: 10,
    package_width_in: 8,
    package_height_in: 4,
    package_weight_lb: 2,
  });
  assert.ok(plan);
  assert.ok(plan.ask_cents < 37199);
  assert.ok(plan.off_after >= 0.28 && plan.off_after <= 0.35); // ~30% off
  assert.ok(plan.ask_cents >= Math.round(39999 * 0.5)); // never below half retail
  assert.ok(plan.profit_cents >= 500);
  assert.equal(plan.elec31, true); // pragma: allowlist secret
});

test("under $20 and already-deep discounts are left alone", () => {
  assert.equal(
    planMsrpDiscountReprice({ title: "Cable", ask_cents: 1599, msrp_cents: 1999 }),
    null,
  );
  assert.equal(
    planMsrpDiscountReprice({
      title: "Used widget",
      ask_cents: 4999,
      msrp_cents: 9999, // already 50% off
    }),
    null,
  );
});

test("profit helper subtracts fee ship and cost", () => {
  // $100 list, 13.25%+$0.40 fee, $12 ship, $9 cost
  const profit = profitAfterFreeShip(10000, { costCents: 900, shipCents: 1200 });
  assert.equal(profit, 10000 - Math.round(10000 * 0.1325) - 40 - 1200 - 900);
});
