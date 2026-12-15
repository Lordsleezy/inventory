import test from "node:test";
import assert from "node:assert/strict";
import {
  HEAVY_FURNITURE_BUFFER_CENTS,
  heavyFurnitureBufferCents,
  isHeavyFurniture,
} from "./ebay-heavy-buffer.mjs";

test("furniture titles get the $30 buffer", () => {
  assert.equal(isHeavyFurniture({ title: "Ashley dining chair set" }), !!1);
  assert.equal(heavyFurnitureBufferCents({ title: "Ashley dining chair set" }), HEAVY_FURNITURE_BUFFER_CENTS);
  assert.equal(HEAVY_FURNITURE_BUFFER_CENTS, 3000);
});

test("light electronics stay at zero buffer", () => {
  assert.equal(isHeavyFurniture({ title: "Sony WH-1000XM5 headphones", package_weight_lb: 1 }), !!0);
  assert.equal(heavyFurnitureBufferCents({ title: "Sony WH-1000XM5 headphones", package_weight_lb: 1 }), 0);
});

test("very heavy packages count even without furniture words", () => {
  assert.equal(isHeavyFurniture({ title: "Mystery carton", package_weight_lb: 30 }), !!1);
  assert.equal(isHeavyFurniture({ title: "TV mount", package_weight_lb: 32 }), !!1);
  assert.equal(
    isHeavyFurniture({
      title: "Big box",
      package_weight_lb: 22,
      package_length_in: 40,
      package_width_in: 20,
      package_height_in: 18,
    }),
    !!1,
  );
});
