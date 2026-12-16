import test from "node:test";
import assert from "node:assert/strict";
import {
  baseTitleWithoutFinish,
  finishVariantSearchQueries,
  lookupFinishVariantPhotos,
  orderFinishVariantsForCycle,
  pickHitForFinish,
  resolveFinishModelStem,
  stemModelCode,
} from "./receive-finish-variants.mjs";

test("stemModelCode strips finish suffixes", () => {
  assert.equal(stemModelCode("V81281BR"), "V81281");
  assert.equal(stemModelCode("V81281"), "V81281");
  assert.equal(stemModelCode("H26004WH"), "H26004");
});

test("resolveFinishModelStem pulls V81281 out of a long form.model title", () => {
  assert.equal(resolveFinishModelStem({
    model: "Dusk To Dawn Outdoor Wall Sconce Oil Rubbed Bronze V81281BR",
    title: "VIANIS LIGHTING Dusk To Dawn Outdoor Wall Sconce",
  }), "V81281");
  assert.equal(resolveFinishModelStem({
    manufacturerCode: "V81281BR",
    model: "Dusk To Dawn Outdoor Wall Sconce",
  }), "V81281");
});

test("finishVariantSearchQueries stay on model+finish not the long title", () => {
  const rows = finishVariantSearchQueries({
    brand: "VIANIS LIGHTING",
    title: "Dusk To Dawn Outdoor Wall Sconce V81281 19.5 in Oil Rubbed Bronze",
    model: "Dusk To Dawn Outdoor Wall Sconce Oil Rubbed Bronze V81281BR",
    description: "Traditional round lantern with finial and beveled glass",
  });
  const bronze = rows.find((row) => row.suffix === "BR");
  assert.ok(bronze);
  assert.match(bronze.query, /V81281BR/i);
  assert.match(bronze.query, /Oil Rubbed Bronze/i);
  assert.match(bronze.query, /round globe finial/i);
  assert.doesNotMatch(bronze.query, /Dusk To Dawn Outdoor Wall Sconce Oil Rubbed/);
});

test("pickHitForFinish rejects rectangular siblings without the carton model", () => {
  const hit = pickHitForFinish([
    {
      image: "https://images.example.com/rect.jpg",
      title: "VIANIS Farmhouse Rectangular Dusk to Dawn Outdoor Wall Sconce Black",
      text_score: 0.95,
    },
    {
      image: "https://images.example.com/round.jpg",
      title: "VIANIS V81281BK Matte Black Round Finial Beveled Glass Lantern",
      text_score: 0.7,
    },
  ], "BK", "V81281", {
    title: "Dusk To Dawn Outdoor Wall Sconce 19.5 in",
    description: "finial beveled glass",
  });
  assert.match(hit?.image || "", /round\.jpg/);
});

test("lookupFinishVariantPhotos returns one photo per finish", async () => {
  const photos = await lookupFinishVariantPhotos(
    {
      brand: "VIANIS LIGHTING",
      title: "Dusk To Dawn Outdoor Wall Sconce V81281",
      model: "Dusk To Dawn Outdoor Wall Sconce Oil Rubbed Bronze V81281BR",
      description: "19.5 Inch round finial beveled glass",
    },
    {
      searchProductImages: async (query) => {
        assert.match(query, /V81281/i);
        assert.doesNotMatch(query, /Dusk To Dawn Outdoor Wall Sconce Oil Rubbed/);
        if (/Bronze|V81281BR/i.test(query)) {
          return [{
            image: "https://images.example.com/bronze.jpg",
            url: "https://www.amazon.com/dp/bronze",
            title: "VIANIS V81281BR Oil Rubbed Bronze Round Finial Lantern",
            text_score: 0.9,
          }];
        }
        if (/Black|V81281BK/i.test(query)) {
          return [{
            image: "https://images.example.com/black.jpg",
            url: "https://www.amazon.com/dp/black",
            title: "VIANIS V81281BK Matte Black Round Finial Lantern",
            text_score: 0.9,
          }];
        }
        if (/White|V81281WH/i.test(query)) {
          return [{
            image: "https://images.example.com/white.jpg",
            url: "https://www.amazon.com/dp/white",
            title: "VIANIS V81281WH White Powder Coat Round Finial Lantern",
            text_score: 0.9,
          }];
        }
        return [{
          image: "https://images.example.com/wrong-shape.jpg",
          title: "VIANIS Farmhouse Rectangular Wall Sconce",
          text_score: 0.99,
        }];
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

test("baseTitleWithoutFinish drops color words", () => {
  assert.match(baseTitleWithoutFinish("VIANIS White Powder Coat Sconce"), /VIANIS.*Sconce/i);
});

test("lookupFinishVariantPhotos returns nothing without a carton model stem", async () => {
  let searched = 0;
  const photos = await lookupFinishVariantPhotos(
    {
      brand: "",
      title: "Dusk To Dawn Outdoor Wall Sconce, 19.5 in x 6.5 in x 8.1 in",
      model: "Dusk To Dawn Outdoor Wall Sconce, 19.5 in x 6.5 in x 8.1 in",
    },
    {
      searchProductImages: async () => {
        searched += 1;
        return [{ image: "https://images.example.com/wrong.jpg", title: "Random sconce", text_score: 0.9 }];
      },
    },
  );
  assert.equal(searched, 0);
  assert.equal(photos.length, 0);
});
