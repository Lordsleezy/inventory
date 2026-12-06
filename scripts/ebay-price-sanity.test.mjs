import test from "node:test";
import assert from "node:assert/strict";
import {
  planPriceSanity,
  skipCollectible,
  estimateRetailCents,
  dealListCents,
  keepFraction,
  profitableFloorCents,
  shipCoverCents,
  cheapestBigBoxCents,
  underBrandNewCents,
  COST_CENTS,
} from "./ebay-price-sanity.mjs";

test("skips collectibles including vinyl, signed gear, and trading cards", () => {
  assert.equal(skipCollectible({ title: "tennessee ernie ford hymns vinyl record", is_collectible: !!0 }), !!1);
  assert.equal(skipCollectible({ title: "Brett Favre Signed Tank Top, Framed" }), !!1);
  assert.equal(skipCollectible({ title: "pokemon booster pack mega evolution" }), !!1);
  assert.equal(skipCollectible({ title: "Dove deodorant 4 pack", is_collectible: !!0 }), !!0);
});

test("deodorant retail estimate matches Paul Walmart ~$30", () => {
  assert.equal(estimateRetailCents({ title: "Dove Advanced Care Deodorant Stick 4-Pack" }), 3000);
});

test("cheapest big-box offer wins (Target over higher Walmart)", () => {
  assert.equal(
    cheapestBigBoxCents([
      { merchant: "Wal-Mart.com", price: 42.98 },
      { merchant: "Target", price: 30 },
      { merchant: "Random Shop", price: 18 },
      { merchant: "Walmart Canada", price: 22 },
    ]),
    3000,
  );
});

test("deal list maximizes profit: deodorant ~$25, mid ~$80 → ~$60", () => {
  // $30 × 50% + $10 ship = $25 → $24.99 ending
  assert.equal(dealListCents(3000, 1000, "Open box"), 2599); // $15 + $10 → rounds to 25.99? 1500+1000=2500 → 2599
  assert.ok(keepFraction(3000, "Open box") === 0.5);
  // $80 × 62.5% + $10 ship = $50 + $10 = $60
  assert.ok(Math.abs(keepFraction(8000, "Open box") - 0.625) < 1e-9);
  assert.equal(dealListCents(8000, 1000, "Open box"), 6099); // 5000+1000=6000 → 6099
});

test("cuts stacked deodorant ask toward ~$25 free-ship deal", () => {
  const plan = planPriceSanity({
    title: "Dove Advanced Care Cucumber & Cactus Water Deodorant Stick 4-Pack",
    brand: "Dove",
    condition: "Open box",
    ask_cents: 6699,
    msrp_cents: null,
    package_length_in: 12,
    package_width_in: 10,
    package_height_in: 6,
    package_weight_lb: 2,
    is_collectible: !!0,
  });
  assert.ok(plan);
  assert.ok(plan.ask_cents >= 2299 && plan.ask_cents <= 2899, `got ${plan.ask_cents}`);
  assert.ok(plan.ship_cents <= 1500);
  assert.ok(plan.delta_cents < 0);
});

test("cuts ask at or above brand-new big-box price", () => {
  const plan = planPriceSanity({
    title: "Homedics Shiatsu Air Foot Massager",
    brand: "Homedics",
    condition: "Open box",
    ask_cents: 9099,
    big_box_retail_cents: 5997,
    package_weight_lb: 8,
    is_collectible: !!0,
  });
  assert.ok(plan);
  assert.equal(plan.reason, "cut_over_retail");
  assert.ok(plan.ask_cents < 5997, `got ${plan.ask_cents}`);
  // ~$60 item keep on ~$60 retail + ship still capped under brand-new
  assert.ok(plan.ask_cents <= underBrandNewCents(5997));
});

test("never raises a cheap brand-new item above retail to hit free-ship floor", () => {
  const plan = planPriceSanity({
    title: "GUM soft pick refills",
    brand: "GUM",
    condition: "New",
    ask_cents: 489,
    big_box_retail_cents: 378,
    package_weight_lb: 0.5,
    is_collectible: !!0,
  });
  assert.equal(plan, null);
});

test("raises underpriced mid-retail toward max-profit ~$60 band", () => {
  const plan = planPriceSanity({
    title: "Some Brand Kitchen Gadget",
    brand: "Acme",
    condition: "Open box",
    ask_cents: 3499,
    big_box_retail_cents: 8000,
    package_weight_lb: 2,
    is_collectible: !!0,
  });
  assert.ok(plan);
  assert.ok(plan.ask_cents >= 5599 && plan.ask_cents <= 6599, `got ${plan.ask_cents}`);
  assert.ok(plan.delta_cents > 0);
});

test("raises underpriced high-MSRP boots toward max-profit keep + ship", () => {
  const plan = planPriceSanity({
    title: "Sharper Image Air Compression Boots Leg Recovery System",
    brand: "Sharper Image",
    condition: "Open box",
    ask_cents: 6599,
    msrp_cents: 19999,
    package_length_in: 18,
    package_width_in: 12,
    package_height_in: 8,
    package_weight_lb: 8,
    is_collectible: !!0,
  });
  assert.ok(plan);
  // $200 × ~70% + ~$15 ship ≈ $155, still under brand-new
  assert.ok(plan.ask_cents >= 14000, `got ${plan.ask_cents}`);
  assert.ok(plan.ask_cents < 19999);
  assert.ok(plan.delta_cents > 0);
});

test("does not change collectible vinyl", () => {
  assert.equal(
    planPriceSanity({
      title: "holiday sing a long with mitch vinyl records",
      condition: "Used - Good",
      ask_cents: 3599,
      msrp_cents: 500,
      is_collectible: !!0,
    }),
    null,
  );
});

test("floor covers $9 cost + ship + thin profit", () => {
  assert.equal(COST_CENTS, 900);
  const floor = profitableFloorCents(1000);
  assert.ok(floor >= 2400 && floor <= 2800, `got ${floor}`);
  assert.equal(shipCoverCents({ package_weight_lb: 2 }), 1000);
});
