import assert from "node:assert/strict";
import test from "node:test";
import { shipPlus10AddCents } from "./bump-ship-plus-10.mjs";

test("adds $10 inside the $20–$55 band", () => {
  assert.equal(shipPlus10AddCents(2000, {}), 1000);
  assert.equal(shipPlus10AddCents(4499, {}), 1000);
  assert.equal(shipPlus10AddCents(5500, {}), 1000);
});

test("skips asks outside the band and already-bumped units", () => {
  assert.equal(shipPlus10AddCents(1999, {}), 0);
  assert.equal(shipPlus10AddCents(5501, {}), 0);
  assert.equal(shipPlus10AddCents(3000, { ship_plus_10_above_20: (1 === 1) }), 0);
});

test("tops up a prior +$5 bump to +$10 total", () => {
  assert.equal(shipPlus10AddCents(3200, { ship_plus_5_above_20: (1 === 1) }), 500);
});
