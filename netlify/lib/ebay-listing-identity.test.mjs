import test from "node:test";
import assert from "node:assert/strict";
import {
  cameraFirstRows,
  cleanModelName,
  listingIdentityTitle,
  ebayAspectsFromIdentity,
  modelNeedsFix,
  extractKnownModel,
  resolveConfidentModel,
  titleWithModel,
} from "./ebay-listing-identity.mjs";

test("cameraFirstRows puts camera ahead of stock", () => {
  const rows = cameraFirstRows([
    { source: "stock", sort_order: 0, path: "s0" },
    { source: "camera", sort_order: 4, path: "c0" },
    { source: "stock", sort_order: 1, path: "s1" },
  ]);
  assert.deepEqual(
    rows.map((r) => r.path),
    ["c0", "s0", "s1"],
  );
});

test("cleanModelName pulls Charge 5 Wi-Fi SE out of a title dump", () => {
  assert.equal(
    cleanModelName("Portable Bluetooth Speaker, Wi-Fi Se, Black", {
      brand: "JBL",
      title: "JBL Portable Bluetooth Speaker, Wi-Fi Se, Black",
    }),
    "",
  );
  assert.equal(
    cleanModelName("JBL Charge 5 Wi-Fi SE Portable Bluetooth Speaker, Black", {
      brand: "JBL",
      title: "JBL Charge 5 Wi-Fi SE Portable Bluetooth Speaker, Black",
    }),
    "Charge 5 Wi-Fi SE",
  );
});

test("listingIdentityTitle builds buyer-facing names", () => {
  assert.equal(
    listingIdentityTitle({
      brand: "JBL",
      model: "Flip 6",
      itemType: "Portable Bluetooth Speaker",
      color: "Black",
    }),
    "JBL Flip 6 Portable Bluetooth Speaker Black",
  );
});

test("ebayAspectsFromIdentity sets Brand and Model arrays", () => {
  assert.deepEqual(
    ebayAspectsFromIdentity({ brand: "Soundcore", model: "Boom 3i", color: "Black" }),
    { Brand: ["Soundcore"], Model: ["Boom 3i"], Color: ["Black"] },
  );
});

test("modelNeedsFix catches title dumps and overlong models", () => {
  assert.equal(modelNeedsFix({ model: "", title: "x" }), "missing");
  assert.equal(
    modelNeedsFix({
      model: "Portable Bluetooth Speaker, Black",
      title: "JBL Portable Bluetooth Speaker, Black",
    }),
    "generic",
  );
  assert.equal(
    modelNeedsFix({
      model: "4'x5'6\" Washable Plush Shag Accent Rug Cream - Room Essentials™: High Pile, Skid-Resistant, Bedroom Area Rug",
      title: "4'x5'6\" Washable Plush Shag Accent Rug Cream - Room Essentials™: High Pile, Skid-Resistant, Bedroom Area Rug",
    }),
    "title_dump",
  );
});

test("resolveConfidentModel uses UPC amazon title for known tokens only when present", () => {
  const hit = resolveConfidentModel({
    unit: { brand: "JBL", model: "Portable Bluetooth Speaker, Black", title: "JBL Portable Bluetooth Speaker, Black", upc: "1" },
    upcRow: { amazon: { title: "JBL Charge 5 Portable Bluetooth Speaker - Black" } },
  });
  assert.equal(hit.model, "Charge 5");
  assert.equal(hit.confidence, "known_token");
  assert.equal(hit.source, "upc_amazon");

  const miss = resolveConfidentModel({
    unit: { brand: "JBL", model: "Portable Bluetooth Speaker, Black", title: "JBL Portable Bluetooth Speaker, Black" },
    upcRow: null,
    manifestLines: [],
  });
  assert.equal(miss, null);
});

test("resolveConfidentModel shortens from manifest when model is a title dump", () => {
  const hit = resolveConfidentModel({
    unit: {
      brand: "Brita",
      model: "Champlain 10-Cup Water Filter Pitcher with 2 Standard Filters",
      title: "BRITA NC1922924",
    },
    manifestLines: [{ description: "Brita Champlain Water Filter Pitcher, 10 Cup with 2 Filters", brand: "Brita" }],
  });
  assert.ok(hit);
  assert.equal(hit.confidence, "upc_short_line");
  assert.match(hit.model, /Champlain/i);
  assert.ok(hit.model.length <= 65);
});

test("resolveConfidentModel does not invent a model without UPC/manifest evidence", () => {
  assert.equal(
    resolveConfidentModel({
      unit: { brand: "JBL", model: "", title: "JBL Portable Bluetooth Speaker, Black" },
    }),
    null,
  );
});

test("extractKnownModel and titleWithModel", () => {
  assert.equal(extractKnownModel("soundcore Boom 3i Black waterproof"), "Boom 3i");
  assert.match(
    titleWithModel(
      { brand: "JBL", title: "JBL Portable Bluetooth Speaker, Black" },
      "Flip 6",
    ),
    /Flip 6/,
  );
});
