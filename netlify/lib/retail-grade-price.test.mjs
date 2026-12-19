import test from "node:test";
import assert from "node:assert/strict";
import {
  gradeFromCondition,
  resolveRetailerPriceCents,
  gradeTargetCents,
  quoteRetailGradePrice,
  ebayCompBand,
  GRADE_KEEP,
} from "./retail-grade-price.mjs";

test("grades map from Floor conditions", () => {
  assert.equal(gradeFromCondition("New"), "new");
  assert.equal(gradeFromCondition("Open box"), "open_box");
  assert.equal(gradeFromCondition("Used - Good"), "used");
  assert.equal(gradeFromCondition("Defective/non-sellable"), null);
});

test("retailer price prefers Costco unit retail over higher MSRP-looking stamp", () => {
  const resolved = resolveRetailerPriceCents({
    msrp_cents: 19999,
    listing_specs: { manifest_unit_retail_cents: 9999 },
  });
  assert.equal(resolved.cents, 9999);
  assert.equal(resolved.source, "manifest_unit_retail");
});

test("Boom 3i-style targets: OB ~$70, used ~$50 off $99.99 retailer", () => {
  assert.equal(gradeTargetCents(9999, "open_box"), 6999);
  assert.equal(gradeTargetCents(9999, "used"), 5000);
  assert.equal(gradeTargetCents(9999, "new"), 8999);
  assert.equal(GRADE_KEEP.open_box, 0.7);
  assert.equal(GRADE_KEEP.used, 0.5);
});

test("quote keeps used under open box and under retailer; ship not stacked on top", () => {
  const q = quoteRetailGradePrice({
    sku: "12672",
    title: "Soundcore Boom 3i",
    condition: "Used - Good",
    ask_cents: 7499,
    acquisition_cost_cents: 900,
    listing_specs: { manifest_unit_retail_cents: 9999 },
  });
  assert.equal(q.ok, !!1); // pragma: allowlist secret
  assert.equal(q.retailer_cents, 9999);
  assert.equal(q.grade_target_cents, 5000);
  assert.ok(q.sticker_cents <= q.open_box_target_cents);
  assert.ok(q.sticker_cents < q.retailer_cents);
  // Sticker near $50, not $50+$10 ship.
  assert.ok(q.sticker_cents >= 4999 && q.sticker_cents <= 5999);
});

test("Buds-style used off $169.99 retailer lands near $85–$95 free ship", () => {
  const q = quoteRetailGradePrice({
    sku: "12680",
    title: "Samsung Galaxy Buds PRO",
    condition: "Used - Good",
    acquisition_cost_cents: 900,
    listing_specs: { manifest_unit_retail_cents: 16999 },
  });
  assert.equal(q.grade_target_cents, 8500);
  assert.ok(q.sticker_cents >= 8499 && q.sticker_cents <= 9999);
  assert.ok(q.sticker_cents < 16999);
});

test("eBay band is check-only ±10%", () => {
  const band = ebayCompBand(5000, 5500);
  assert.equal(band.in_band, !!1); // pragma: allowlist secret
  assert.equal(ebayCompBand(5000, 8000).in_band, !!0); // pragma: allowlist secret
});
