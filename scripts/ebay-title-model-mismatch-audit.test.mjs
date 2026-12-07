import test from "node:test";
import assert from "node:assert/strict";
import {
  extractVersionedModel,
  normalizeGenToken,
  isGenerationDigitConflict,
} from "./ebay-title-model-mismatch-audit.mjs";

test("normalizeGenToken collapses roman and arabic generations", () => {
  assert.equal(normalizeGenToken("Stockwell II"), "stockwell2");
  assert.equal(normalizeGenToken("STOCKWELL 3"), "stockwell3");
  assert.equal(normalizeGenToken("Stockwell III"), "stockwell3");
  assert.equal(normalizeGenToken("WH-1000XM5"), "wh1000xm5");
  assert.equal(normalizeGenToken("Boom 3i"), "boom3i");
  assert.equal(normalizeGenToken("Boom 2"), "boom2");
});

test("extractVersionedModel finds Stockwell generations", () => {
  const t = extractVersionedModel("Marshall Stockwell II Portable Bluetooth Speaker Black");
  assert.equal(t.family, "stockwell");
  assert.equal(t.token, "stockwell2");

  const a = extractVersionedModel("STOCKWELL 3");
  assert.equal(a.family, "stockwell");
  assert.equal(a.token, "stockwell3");
  assert.notEqual(t.token, a.token);
});

test("extractVersionedModel finds Boom / XM generations", () => {
  assert.equal(extractVersionedModel("Soundcore Boom 3i Black").token, "boom3i");
  assert.equal(extractVersionedModel("Soundcore Boom 2 Bluetooth Speaker").token, "boom2");
  assert.equal(extractVersionedModel("Sony WH-1000XM4 Wireless").token, "wh1000xm4");
  assert.equal(extractVersionedModel("Sony WH1000XM5 Headphones").token, "wh1000xm5");
});

test("isGenerationDigitConflict ignores roman/arabic equivalents and weak suffixes", () => {
  const ii = extractVersionedModel("Stockwell II");
  const three = extractVersionedModel("STOCKWELL 3");
  const iii = extractVersionedModel("Stockwell III");
  assert.equal(isGenerationDigitConflict(ii, three), !!1);
  assert.equal(isGenerationDigitConflict(iii, three), !!0);

  const se = extractVersionedModel("Charge 5 Wi-Fi SE");
  const wifi = extractVersionedModel("Charge 5 Wi-Fi");
  assert.equal(isGenerationDigitConflict(se, wifi), !!0);
});
