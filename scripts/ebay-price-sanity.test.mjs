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
  resolveBrandNewRetail,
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

test("cheapest big-box drops clearance outliers far below the pack", () => {
  assert.equal(
    cheapestBigBoxCents([
      { merchant: "Wal-Mart.com", price: 42.98 },
      { merchant: "Target", price: 30 },
      { merchant: "Random Shop", price: 18 },
      { merchant: "Walmart Canada", price: 22 },
    ]),
    3000,
  );
  // Nest-like: ignore a bogus $88 when Kohl's/Lowe's sit at $169/$249
  assert.equal(
    cheapestBigBoxCents([
      { merchant: "Kohl's", price: 169 },
      { merchant: "Lowe's", price: 249 },
      { merchant: "Sam's Club", price: 249 },
      { merchant: "Amazon", price: 87.99 },
    ]),
    16900,
  );
});

test("mild deal band: deodorant ~$25, Nest-on-$88 ~$70 — not Black Friday", () => {
  assert.ok(Math.abs(keepFraction(3000, "Open box") - 0.83) < 1e-9);
  assert.equal(dealListCents(3000, 1000, "Open box"), 2499); // $30 × 0.83
  assert.ok(Math.abs(keepFraction(8800, "Open box") - 0.8) < 1e-9);
  assert.equal(dealListCents(8800, 1000, "Open box"), 7099); // $88 × 0.80 → $70.40 → 70.99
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
  assert.ok(plan.ask_cents >= 2299 && plan.ask_cents <= 2699, `got ${plan.ask_cents}`);
  assert.ok(plan.ship_cents <= 1500);
  assert.ok(plan.delta_cents < 0);
});

test("cuts ask at or above brand-new but keeps a mild deal (not half off)", () => {
  const plan = planPriceSanity({
    title: "Homedics Shiatsu Air Foot Massager",
    brand: "Homedics",
    condition: "Open box",
    ask_cents: 9099,
    big_box_retail_cents: 5997,
    package_weight_lb: 12,
    package_length_in: 18,
    package_width_in: 16,
    package_height_in: 10,
    is_collectible: !!0,
  });
  assert.ok(plan);
  assert.equal(plan.reason, "cut_over_retail");
  assert.ok(plan.ask_cents < 5997, `got ${plan.ask_cents}`);
  assert.ok(plan.ask_cents >= 4500, `too deep a cut: ${plan.ask_cents}`);
  assert.ok(plan.ask_cents <= underBrandNewCents(5997));
  assert.equal(plan.ship_cents, 2000);
});

test("Nest on ~$88 street targets ~$70 mild deal", () => {
  const plan = planPriceSanity({
    title: "Google Nest Learning Thermostat",
    brand: "Google",
    condition: "Open box",
    ask_cents: 5899,
    big_box_retail_cents: 8799,
    package_weight_lb: 2,
    is_collectible: !!0,
  });
  assert.ok(plan);
  assert.ok(plan.ask_cents >= 6899 && plan.ask_cents <= 7599, `got ${plan.ask_cents}`);
  assert.ok(plan.delta_cents > 0);
});

test("raises underpriced mid-retail toward ~80% of brand-new", () => {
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
  assert.ok(plan.ask_cents >= 6199 && plan.ask_cents <= 6799, `got ${plan.ask_cents}`);
  assert.ok(plan.delta_cents > 0);
});

test("bulky cart bakes ~$20 ship into the floor", () => {
  assert.equal(
    shipCoverCents({
      title: "Brightroom 4 Drawer Cart White",
      package_weight_lb: 12,
      package_length_in: 24,
      package_width_in: 16,
      package_height_in: 10,
    }),
    2000,
  );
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



test("resolveBrandNewRetail rejects Nest-style bogus low vs MSRP/Amazon", () => {
  const r = resolveBrandNewRetail({
    title: "Google Nest Learning Thermostat",
    msrp_cents: 34999,
    amazon_retail_cents: 34999,
    listing_specs: { marketplace_pricing: { lowest_retail_usd: 87.99, current_typical_retail_usd: 87.99 } },
  });
  assert.ok(r.cents >= 30000, `got ${r.cents} via ${r.source}`);
  assert.ok(r.rejected.some((x) => /below_\d+pct_of_reliable_anchor/.test(x.reason)));
});

test("resolveBrandNewRetail Nest pack anchors to ~$249 street not flash", () => {
  const r = resolveBrandNewRetail({
    title: "Google Nest Learning Thermostat",
    msrp_cents: 34999,
    retail_offers: [
      { merchant: "Best Buy", price: 87.99, list_price: 249.99 },
      { merchant: "NORDSTROM.com", price: 149.4, list_price: 249 },
      { merchant: "Kohl's", price: 169, list_price: 249.99 },
      { merchant: "Lowe's", price: 249 },
      { merchant: "Target", price: 179, list_price: 249 },
      { merchant: "Sam's Club", price: 249 },
      { merchant: "Wal-Mart.com", price: 249 },
      { merchant: "Amazon", price: 349.99 },
    ],
  });
  assert.equal(r.cents, 24900);
  assert.equal(r.source, "big_box_cluster");
});

test("resolveBrandNewRetail prefers marketplace street when MSRP is understated (Brio)", () => {
  const r = resolveBrandNewRetail({
    title: "Brio Countertop Nugget Ice Maker",
    msrp_cents: 21299,
    listing_specs: { marketplace_pricing: { lowest_retail_usd: 499.99, current_typical_retail_usd: 499.99 } },
  });
  assert.equal(r.cents, 49999);
});

test("drops Best Buy Nest flash and prefers $249 pack", () => {
  assert.equal(
    cheapestBigBoxCents([
      { merchant: "Best Buy", price: 87.99, list_price: 249.99 },
      { merchant: "NORDSTROM.com", price: 149.4, list_price: 249 },
      { merchant: "Kohl's", price: 169, list_price: 249.99 },
      { merchant: "Lowe's", price: 249 },
      { merchant: "Target", price: 179, list_price: 249 },
      { merchant: "Wal-Mart.com", price: 249 },
      { merchant: "Amazon", price: 349.99 },
    ]),
    24900,
  );
});

test("Sonicare prefers Walmart over lone Amazon low", () => {
  assert.equal(
    cheapestBigBoxCents([
      { merchant: "Wal-Mart.com", price: 170.91 },
      { merchant: "Amazon", price_cents: 9080 },
    ]),
    17091,
  );
});
