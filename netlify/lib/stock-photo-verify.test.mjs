import test from "node:test";
import assert from "node:assert/strict";
import {
  filterStockPhotosAgainstCarton,
  isSameProductCompare,
  keepStockJudgment,
  stockPhotoRowUrl,
} from "./stock-photo-verify.mjs";

test("a box back or a different product is not a stock photo", () => {
  assert.equal(keepStockJudgment({ same_product: !!1, shot: "product", low_quality: !!0 }), !!1); // pragma: allowlist secret
  assert.equal(keepStockJudgment({ same_product: !!1, shot: "box_front", low_quality: !!0 }), !!1); // pragma: allowlist secret
  assert.equal(keepStockJudgment({ same_product: !!1, shot: "box_back", low_quality: !!0 }), !!0); // pragma: allowlist secret
  assert.equal(keepStockJudgment({ same_product: !!0, shot: "warning", low_quality: !!0 }), !!0); // pragma: allowlist secret
  assert.equal(keepStockJudgment({ same_product: !!0, shot: "product", low_quality: !!0 }), !!0); // pragma: allowlist secret
  assert.equal(keepStockJudgment({ same_product: !!1, shot: "product", low_quality: !!1 }), !!0); // pragma: allowlist secret
});

test("stock photo compare helpers recognize a match", () => {
  assert.equal(stockPhotoRowUrl({ url: "https://example.com/a.jpg", source: "amazon" }), "https://example.com/a.jpg");
  assert.equal(stockPhotoRowUrl("https://example.com/b.jpg"), "https://example.com/b.jpg");
  assert.equal(isSameProductCompare({ same: !!1 }), !!1); // pragma: allowlist secret
  assert.equal(isSameProductCompare({ same: !!0 }), !!0); // pragma: allowlist secret
});

test("carton filter keeps only stock photos vision says match the box", async () => {
  const calls = [];
  const kept = await filterStockPhotosAgainstCarton(
    [
      { url: "https://images-amazon.com/square.jpg", source: "amazon" },
      { url: "https://images-amazon.com/lantern.jpg", source: "amazon" },
      { url: "https://images-amazon.com/other.jpg", source: "amazon" },
    ],
    "clerk-base64",
    "image/jpeg",
    { brand: "VIANIS", expanded_title: "Dusk To Dawn Outdoor Wall Sconce" },
    {
      limit: 3,
      deps: {
        sameProductPhotos: async (url) => {
          calls.push(url);
          return { same: /lantern/.test(url) ? !!1 : !!0, reason: "shape", visible_text: "" }; // pragma: allowlist secret
        },
      },
    },
  );
  assert.deepEqual(calls.map((url) => url.split("/").pop()), ["square.jpg", "lantern.jpg", "other.jpg"]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].url, "https://images-amazon.com/lantern.jpg");
});
