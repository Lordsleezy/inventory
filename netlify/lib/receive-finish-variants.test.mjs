import test from "node:test";
import assert from "node:assert/strict";
import {
  baseTitleWithoutFinish,
  finishVariantSearchQueries,
  lookupFinishVariantPhotos,
  orderFinishVariantsForCycle,
  stemModelCode,
} from "./receive-finish-variants.mjs";

test("stemModelCode strips finish suffixes", () => {
  assert.equal(stemModelCode("V81281BR"), "V81281");
  assert.equal(stemModelCode("V81281"), "V81281");
  assert.equal(stemModelCode("H26004WH"), "H26004");
});

test("finishVariantSearchQueries cover bronze black white for V81281", () => {
  const rows = finishVariantSearchQueries({
    brand: "VIANIS LIGHTING",
    title: "Dusk To Dawn Outdoor Wall Sconce V81281 19.5 in",
    model: "V81281",
  });
  assert.ok(rows.some((row) => row.suffix === "BR" && /V81281BR/i.test(row.query) && /Oil Rubbed Bronze/i.test(row.query)));
  assert.ok(rows.some((row) => row.suffix === "BK" && /V81281BK/i.test(row.query)));
  assert.ok(rows.some((row) => row.suffix === "WH" && /V81281WH/i.test(row.query)));
  assert.match(baseTitleWithoutFinish("VIANIS White Powder Coat Sconce"), /VIANIS.*Sconce/i);
});

test("lookupFinishVariantPhotos returns one photo per finish", async () => {
  const photos = await lookupFinishVariantPhotos(
    {
      brand: "VIANIS LIGHTING",
      title: "Dusk To Dawn Outdoor Wall Sconce V81281",
      model: "V81281",
    },
    {
      searchProductImages: async (query) => {
        if (/Bronze|V81281BR/i.test(query)) {
          return [{
            image: "https://images.example.com/bronze.jpg",
            url: "https://www.amazon.com/dp/bronze",
            title: "VIANIS V81281BR Oil Rubbed Bronze Wall Sconce",
            text_score: 0.9,
          }];
        }
        if (/Black|V81281BK/i.test(query)) {
          return [{
            image: "https://images.example.com/black.jpg",
            url: "https://www.amazon.com/dp/black",
            title: "VIANIS V81281BK Matte Black Wall Sconce",
            text_score: 0.9,
          }];
        }
        if (/White|V81281WH/i.test(query)) {
          return [{
            image: "https://images.example.com/white.jpg",
            url: "https://www.amazon.com/dp/white",
            title: "VIANIS V81281WH White Powder Coat Wall Sconce",
            text_score: 0.9,
          }];
        }
        return [];
      },
    },
  );
  assert.equal(photos.length, 3);
  assert.deepEqual(photos.map((row) => row.finish_suffix), ["BR", "BK", "WH"]);
  assert.match(photos[0].url, /bronze/);
});

test("orderFinishVariantsForCycle puts a different finish first", () => {
  const ordered = orderFinishVariantsForCycle([
    { url: "https://example.com/black.jpg", finish: "Matte Black", finish_suffix: "BK" },
    { url: "https://example.com/bronze.jpg", finish: "Oil Rubbed Bronze", finish_suffix: "BR" },
    { url: "https://example.com/white.jpg", finish: "White", finish_suffix: "WH" },
  ], { finish_suffix: "BK", title: "Matte Black" });
  assert.equal(ordered[0].finish_suffix, "BR");
  assert.ok(ordered.some((row) => row.finish_suffix === "BK"));
});
