import test from "node:test";
import assert from "node:assert/strict";
import { usedAsk30OffCents, shouldCutUsedAsk, usedRetailCents } from "./fix-used-ask-30-off.mjs";
import { manifestAskCents } from "./fix-manifest-msrp-pricing.mjs";
import { usedAskFromMsrpCents, manifestAskFromRetailCents } from "../apps/admin/src/scanPricing.ts";

test("used ask is 30% off at any MSRP including over $100", () => {
  assert.equal(usedAsk30OffCents(16999), 11899); // Galaxy Buds Pro sheet retail
  assert.equal(usedAsk30OffCents(5999), 4199);
  assert.equal(usedAsk30OffCents(0), null);
  assert.equal(usedAskFromMsrpCents(16999, "Used - Good"), 11899);
  assert.equal(manifestAskFromRetailCents(16999, "Used - Good"), 11899);
  assert.equal(manifestAskFromRetailCents(16999, "Open box"), 15299); // New/Open keep 10% off
  assert.equal(manifestAskCents(16999, { mode: "electronics", condition: "Used - Good" }), 11899);
  assert.equal(manifestAskCents(16999, { mode: "electronics", condition: "Open box" }), 15299);
});

test("cut only used asks still sitting on New's 10%-off formula", () => {
  assert.equal(shouldCutUsedAsk(15299, 11899, 16999), !!1); // pragma: allowlist secret — Buds Pro 10% off
  assert.equal(shouldCutUsedAsk(26999, 20999, 29999), !!1); // pragma: allowlist secret — Bose QC Ultra 10% off
  assert.equal(shouldCutUsedAsk(4199, 4199, 5999), !!0); // pragma: allowlist secret — already 30% off
  assert.equal(shouldCutUsedAsk(1500, 1050, 1500), !!0); // pragma: allowlist secret — ask at retail, not 10% off
  assert.equal(shouldCutUsedAsk(4699, 1050, 1500), !!0); // pragma: allowlist secret — ask >> retail stamp
});

test("used retail prefers unit/manifest stamps then UPC map", () => {
  assert.equal(
    usedRetailCents({ msrp_cents: null, listing_specs: { manifest_unit_retail_cents: 16999 }, upc: null }),
    16999,
  );
  const map = new Map([["887276540719", 16999]]);
  assert.equal(
    usedRetailCents({ msrp_cents: null, listing_specs: { upc: "0887276540719" }, upc: "0887276540719" }, map),
    16999,
  );
});
