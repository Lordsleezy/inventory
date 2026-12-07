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

test("deal keep: everyday ~30% off; high-ticket firmer", () => {
  assert.equal(keepFraction(3000, "Open box"), 0.7);
  assert.equal(dealListCents(3000, 1000, "Open box"), 2199); // 70% of $30
  assert.equal(keepFraction(8000, "Open box"), 0.7);
  assert.equal(dealListCents(8000, 1000, "Open box"), 5699); // 70% of $80
  assert.equal(keepFraction(23999, "Open box"), 0.85);
  const sauna = dealListCents(23999, 2000, "Open box");
  assert.ok(sauna >= 20000 && sauna <= 20500, `sauna got ${sauna}`); // 85% of $240
  const nest = dealListCents(24900, 1000, "Used - Good");
  assert.ok(nest >= 18500 && nest <= 19000, `Nest got ${nest}`); // 75% used of $249
});

test("cuts stacked deodorant ask toward ~30% off retail", () => {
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
  // 70% of $30 ≈ $21 sits under free-ship floor → land on floor (~$26).
  assert.ok(plan.ask_cents >= 2499 && plan.ask_cents <= 2799, `got ${plan.ask_cents}`);
  assert.ok(plan.ship_cents <= 1500);
  assert.ok(plan.delta_cents < 0);
});

test("cuts ask at or above brand-new toward 30% off", () => {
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
  // 70% of ~$60 ≈ $42; bulky floor may lift a bit
  assert.ok(plan.ask_cents >= 3500 && plan.ask_cents <= 4800, `got ${plan.ask_cents}`);
  assert.equal(plan.ship_cents, 2000);
});

test("Nest above deal cuts down; deeper than 50% off raises toward deal", () => {
  const high = planPriceSanity({
    title: "Google Nest Learning Thermostat",
    brand: "Google",
    condition: "Used - Good",
    ask_cents: 22999,
    big_box_retail_cents: 24900,
    package_weight_lb: 2,
    is_collectible: !!0,
  });
  assert.ok(high);
  assert.ok(high.ask_cents >= 18500 && high.ask_cents <= 19000, `got ${high.ask_cents}`);
  assert.ok(high.delta_cents < 0);

  const deep = planPriceSanity({
    title: "Google Nest Learning Thermostat",
    brand: "Google",
    condition: "Used - Good",
    ask_cents: 7299,
    big_box_retail_cents: 24900,
    package_weight_lb: 2,
    is_collectible: !!0,
  });
  assert.ok(deep);
  assert.equal(deep.reason, "raise_deep_discount");
  assert.ok(deep.ask_cents >= 18500 && deep.ask_cents <= 19000, `got ${deep.ask_cents}`);
  assert.ok(deep.delta_cents > 0);
});

test("raises mid-retail asks that sit more than 50% off brand-new", () => {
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
  assert.equal(plan.reason, "raise_deep_discount");
  assert.ok(plan.ask_cents >= 5500 && plan.ask_cents <= 5799, `got ${plan.ask_cents}`); // 70% of $80
});

test("Homedics steam sauna deep underprice raises near $200 deal", () => {
  const plan = planPriceSanity({
    title: "Homedic Homedics Premium Steam Sauna Black",
    brand: "Homedic",
    condition: "Open box",
    ask_cents: 9299,
    msrp_cents: 27999,
    big_box_retail_cents: 23999,
    package_weight_lb: 18,
    package_length_in: 68,
    package_width_in: 34,
    package_height_in: 34,
    is_collectible: !!0,
  });
  assert.ok(plan);
  assert.equal(plan.reason, "raise_deep_discount");
  assert.ok(plan.ask_cents >= 20000 && plan.ask_cents <= 20500, `got ${plan.ask_cents}`);
});

test("Homedics massaging cushion over street retail cuts toward deal", () => {
  const plan = planPriceSanity({
    title: "Homedics Massaging Cushion, Black",
    brand: "Homedics",
    condition: "Used - Fair",
    ask_cents: 13999,
    package_weight_lb: 4,
    is_collectible: !!0,
  });
  assert.ok(plan);
  assert.ok(plan.delta_cents < 0);
  assert.ok(plan.ask_cents >= 4000 && plan.ask_cents <= 5500, `got ${plan.ask_cents}`);
});

test("cuts JBL / Soundcore speaker asks that sit near full retail", () => {
  const jbl = planPriceSanity({
    title: "JBL Flip 6 Portable Bluetooth Speaker",
    brand: "JBL",
    condition: "Open box",
    ask_cents: 10999,
    big_box_retail_cents: 9999,
    package_weight_lb: 2,
    is_collectible: !!0,
  });
  assert.ok(jbl);
  assert.ok(jbl.ask_cents >= 6899 && jbl.ask_cents <= 7299, `JBL got ${jbl.ask_cents}`); // 70% of $100
  assert.ok(jbl.delta_cents < 0);

  const soundcore = planPriceSanity({
    title: "Soundcore Motion Boom Plus Portable Speaker",
    brand: "Anker",
    condition: "Open box",
    ask_cents: 8499,
    big_box_retail_cents: 9999,
    package_weight_lb: 3,
    is_collectible: !!0,
  });
  assert.ok(soundcore);
  assert.ok(soundcore.ask_cents >= 6899 && soundcore.ask_cents <= 7099, `Soundcore got ${soundcore.ask_cents}`);
  assert.ok(soundcore.delta_cents < 0);
});

test("estimates brand-tier street retail for speakers missing MSRP", () => {
  assert.equal(
    estimateRetailCents({ title: "JBL Charge 5 Wi-Fi SE Portable Bluetooth Speaker Black", brand: "JBL" }),
    9999,
  );
  assert.equal(
    estimateRetailCents({ title: "JBL Portable Bluetooth Speaker, Wi-Fi Se, Black", brand: "JBL" }),
    9999,
  );
  assert.equal(
    estimateRetailCents({ title: "Soundcore Portable Speaker, Black", brand: "Soundcore" }),
    9999,
  );
  const jbl = planPriceSanity({
    title: "JBL Charge 5 Wi-Fi SE Portable Bluetooth Speaker Black",
    brand: "JBL",
    condition: "Used - Good",
    ask_cents: 16299,
    package_weight_lb: 2,
    is_collectible: !!0,
  });
  assert.ok(jbl);
  // 65% of ~$100 street ≈ $64.99 — not 65% of $249 list.
  assert.ok(jbl.ask_cents >= 6299 && jbl.ask_cents <= 6699, `JBL got ${jbl.ask_cents}`);
  const soundcore = planPriceSanity({
    title: "Soundcore Portable Speaker, Black",
    brand: "Soundcore",
    condition: "Used - Good",
    ask_cents: 8499,
    package_weight_lb: 2,
    is_collectible: !!0,
  });
  assert.ok(soundcore);
  assert.ok(soundcore.ask_cents >= 6399 && soundcore.ask_cents <= 6699, `Soundcore got ${soundcore.ask_cents}`);
});

test("rejects inflated JBL list/manifest MSRP in favor of ~$100 street", () => {
  const r = resolveBrandNewRetail({
    title: "JBL Charge 5 Wi-Fi SE Portable Bluetooth Speaker Black",
    brand: "JBL",
    msrp_cents: 24999,
    listing_specs: { manifest_unit_retail_cents: 17999 },
  });
  assert.equal(r.cents, 9999);
  assert.equal(r.source, "commodity_estimate");
  assert.ok(r.rejected.some((x) => /inflated_list_vs_commodity/.test(x.reason)));

  const plan = planPriceSanity({
    title: "JBL Charge 5 Wi-Fi Portable Bluetooth Speaker Black",
    brand: "JBL",
    condition: "Used - Good",
    ask_cents: 11699,
    msrp_cents: 24999,
    listing_specs: { manifest_unit_retail_cents: 17999 },
    package_weight_lb: 2,
    is_collectible: !!0,
  });
  assert.ok(plan);
  assert.ok(plan.ask_cents >= 6299 && plan.ask_cents <= 6699, `got ${plan.ask_cents}`);
  assert.equal(plan.retail_cents, 9999);
  assert.equal(plan.retail_source, "commodity_estimate");
});

test("Nest Wifi smart-speaker pack is not a $100 Bluetooth speaker commodity", () => {
  assert.equal(
    estimateRetailCents({
      title: "Google Nest Wifi Router And 2 Points - Wifi Extender With Smart Speaker",
      brand: "Google",
    }),
    null,
  );
  const plan = planPriceSanity({
    title: "Google Nest Wifi Router And 2 Points - Wifi Extender With Smart Speaker",
    brand: "Google",
    condition: "Used - Good",
    ask_cents: 9399,
    msrp_cents: 34900,
    package_weight_lb: 4,
    is_collectible: !!0,
  });
  // Deeper than 50% off — raise toward used deal (~65% of MSRP), not a $100 speaker guess.
  assert.ok(plan);
  assert.equal(plan.reason, "raise_deep_discount");
  assert.equal(plan.retail_cents, 34900);
  assert.ok(plan.ask_cents >= 26000 && plan.ask_cents <= 26500, `got ${plan.ask_cents}`);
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

test("rejects bogus low Floor MSRP when same-title siblings sit near real street (Kidde)", () => {
  const r = resolveBrandNewRetail({
    title: "Kidde Smart Smoke & CO Detector With Ring",
    brand: "Kidde",
    msrp_cents: 1400,
    sibling_msrp_cents: 9999,
    big_box_retail_cents: 7497,
  });
  assert.ok(r.cents >= 7000, `got ${r.cents} via ${r.source}`);
  assert.ok(r.rejected.some((x) => /bogus_low_msrp/.test(x.reason)));
});

test("raises disaster underprice after rejecting bogus MSRP (Kidde $14)", () => {
  const plan = planPriceSanity({
    title: "Kidde Smart Smoke & CO Detector With Ring, Hardwire & AA Battery",
    brand: "Kidde",
    condition: "Used - Good",
    ask_cents: 1399,
    msrp_cents: 1400,
    sibling_msrp_cents: 9999,
    big_box_retail_cents: 7497,
    package_weight_lb: 2,
    is_collectible: !!0,
  });
  assert.ok(plan);
  // Deep-discount raise covers Kidde; disaster path remains for edge cases under 50% off.
  assert.ok(
    plan.reason === "raise_deep_discount" || plan.reason === "raise_disaster_underprice",
    plan.reason,
  );
  assert.ok(plan.ask_cents >= 4500 && plan.ask_cents <= 7000, `got ${plan.ask_cents}`);
  assert.ok(plan.delta_cents > 0);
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
