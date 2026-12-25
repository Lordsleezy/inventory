import test from "node:test";
import assert from "node:assert/strict";
import {
  planEbayPlus10Over20,
  retailCentsForPlus10,
  PLUS_10_FLAG,
} from "./ebay-plus-10-over-20.mjs";

test("retailCentsForPlus10 takes the highest known retail", () => {
  assert.equal(
    retailCentsForPlus10({ msrp_cents: 5000, listing_specs: { retail_cents: 8000 } }),
    8000,
  );
  assert.equal(retailCentsForPlus10({ ask_cents: 3000 }), null);
});

test("skips at or under $20, non-eBay, and already bumped", () => {
  assert.equal(planEbayPlus10Over20({ ask_cents: 2000, listed_on: ["ebay"] }).skip, "at_or_under_20");
  assert.equal(planEbayPlus10Over20({ ask_cents: 2500, listed_on: ["depop"] }).skip, "not_on_ebay");
  assert.equal(
    planEbayPlus10Over20({
      ask_cents: 3000,
      listed_on: ["ebay"],
      listing_specs: { [PLUS_10_FLAG]: !!1 }, // pragma: allowlist secret
    }).skip,
    "already_bumped",
  );
});

test("adds $10 when over $20 and under retail", () => {
  const plan = planEbayPlus10Over20({
    ask_cents: 2999,
    msrp_cents: 5999,
    listed_on: ["ebay"],
  });
  assert.equal(plan.add_cents, 1000);
  assert.equal(plan.next_ask_cents, 3999);
  assert.equal(plan.reason, "plus_10_under_retail");
});

test("skips when +$10 would meet or exceed retail", () => {
  assert.equal(
    planEbayPlus10Over20({ ask_cents: 5500, msrp_cents: 5999, listed_on: ["ebay"] }).skip,
    "would_meet_or_exceed_retail",
  );
  assert.equal(
    planEbayPlus10Over20({ ask_cents: 5000, msrp_cents: 6000, listed_on: ["ebay"] }).skip,
    "would_meet_or_exceed_retail",
  );
});

test("still bumps when retail is unknown", () => {
  const plan = planEbayPlus10Over20({ ask_cents: 4500, listed_on: ["ebay"] });
  assert.equal(plan.add_cents, 1000);
  assert.equal(plan.next_ask_cents, 5500);
  assert.equal(plan.reason, "plus_10_no_retail");
});
