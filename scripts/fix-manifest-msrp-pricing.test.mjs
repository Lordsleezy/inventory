import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeUpc,
  titleCaseManifestDescription,
  manifestAskCents,
  clampOpenBoxAsk,
  manifestProductFamilyKey,
  maxFamilyRetailCents,
} from "./fix-manifest-msrp-pricing.mjs";

test("normalizeUpc keeps Costco UPC-A and strips EAN wrapper zero", () => {
  assert.equal(normalizeUpc("194644388744,"), "194644388744");
  assert.equal(normalizeUpc("0194644388744"), "194644388744");
  assert.equal(normalizeUpc("00" + "194644388744"), "194644388744");
});

test("titleCaseManifestDescription cleans Costco shorthand", () => {
  assert.equal(titleCaseManifestDescription("SOUNDCORE BOOM 3I BLACK"), "Soundcore Boom 3i Black");
  assert.equal(titleCaseManifestDescription("BOSE QC EARBUDS"), "Bose QC Earbuds");
  assert.equal(titleCaseManifestDescription("NETGEAR ORBI AX6000"), "Netgear Orbi AX6000");
});

test("electronics ask is exactly 10% off Unit Retail (MSRP)", () => {
  assert.equal(manifestAskCents(9999, { mode: "electronics" }), 8999);
  assert.equal(manifestAskCents(11899, { mode: "electronics" }), 10709);
  assert.equal(manifestAskCents(9999, { mode: "electronics", condition: "Open box" }), 8999);
  assert.equal(manifestAskCents(9999, { mode: "electronics", condition: "Used - Good" }), 6999);
});

test("open box ask raises below 30% off; leaves stronger asks alone", () => {
  assert.equal(clampOpenBoxAsk(1799, 2999), 2099); // was >30% off → 30% off floor
  assert.equal(clampOpenBoxAsk(2999, 2999), 2999); // at retail — keep
  assert.equal(clampOpenBoxAsk(4199, 3500), 4199); // above retail — keep (profit)
  assert.equal(clampOpenBoxAsk(2500, 2999), 2500); // already in range
});

test("XM5 sale + MSRP rows collapse to one family and keep the higher MSRP", () => {
  assert.equal(
    manifestProductFamilyKey("SONY WH1000XM5 HEADPHONES", "Sony"),
    manifestProductFamilyKey("SONY WH1000XM5/B", "Sony"),
  );
  const lines = [
    { description: "SONY WH1000XM5 HEADPHONES", brand: "Sony", unit_retail_cents: 22999 },
    { description: "SONY WH1000XM5/B", brand: "Sony", unit_retail_cents: 39999 },
    { description: "SOUNDCORE BOOM 2", brand: "Soundcore", unit_retail_cents: 100 }, // refund junk
  ];
  assert.equal(maxFamilyRetailCents(lines, lines[0]), 39999);
  assert.equal(manifestAskCents(39999, { mode: "electronics" }), 35999);
});
