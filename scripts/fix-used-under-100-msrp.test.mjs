import test from "node:test";
import assert from "node:assert/strict";
import { usedUnder100AskCents, effectiveRetailCents } from "./fix-used-under-100-msrp.mjs";
import { isUsedCondition, manifestAskCents } from "./fix-manifest-msrp-pricing.mjs";

test("used under $100 MSRP ask is 30% off", () => {
  assert.equal(usedUnder100AskCents(9999), 6999);
  assert.equal(usedUnder100AskCents(7999), 5599);
  assert.equal(usedUnder100AskCents(10000), null); // not under $100
  assert.equal(usedUnder100AskCents(0), null);
});

test("effective retail uses highest under-$100 reference (street retail counts)", () => {
  assert.equal(
    effectiveRetailCents({
      msrp_cents: 8000,
      listing_specs: { manifest_unit_retail_cents: 9999, retail_cents: 7500 },
    }),
    9999,
  );
  // Canon Ivy-style: list MSRP $119.99 but Amazon retail $95.25 → under-$100 rule applies.
  assert.equal(
    effectiveRetailCents({ msrp_cents: null, listing_specs: { msrp_cents: 11999, retail_cents: 9525 } }),
    9525,
  );
  assert.equal(effectiveRetailCents({ msrp_cents: null, listing_specs: { retail_cents: 9525 } }), 9525);
  assert.equal(effectiveRetailCents({ msrp_cents: 11999, listing_specs: {} }), null);
  assert.equal(effectiveRetailCents({ msrp_cents: null, listing_specs: {} }), null);
});

test("electronics used is 30% off at any MSRP; open box stays 10% off", () => {
  assert.equal(manifestAskCents(9999, { mode: "electronics", condition: "Used - Good" }), 6999);
  assert.equal(manifestAskCents(9999, { mode: "electronics", condition: "Open box" }), 8999);
  assert.equal(manifestAskCents(39999, { mode: "electronics", condition: "Used - Good" }), 27999);
  assert.equal(manifestAskCents(16999, { mode: "electronics", condition: "Used - Good" }), 11899);
  assert.ok(isUsedCondition("Used - Good"));
  assert.ok(isUsedCondition("Excellent"));
  assert.equal(isUsedCondition("Open box"), false);
  assert.equal(isUsedCondition("New"), false);
});
