import test from "node:test";
import assert from "node:assert/strict";
import {
  cameraFirstRows,
  cleanModelName,
  listingIdentityTitle,
  ebayAspectsFromIdentity,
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
  assert.equal(
    listingIdentityTitle({
      brand: "Marshall",
      model: "Stockwell II",
      itemType: "Portable Bluetooth Speaker",
      color: "Black",
    }),
    "Marshall Stockwell II Portable Bluetooth Speaker Black",
  );
});

test("ebayAspectsFromIdentity sets Brand and Model arrays", () => {
  assert.deepEqual(
    ebayAspectsFromIdentity({ brand: "Soundcore", model: "Boom 3i", color: "Black" }),
    { Brand: ["Soundcore"], Model: ["Boom 3i"], Color: ["Black"] },
  );
});
