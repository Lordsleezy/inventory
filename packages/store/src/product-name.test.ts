import assert from "node:assert/strict";
import test from "node:test";
import { cleanProductIdentity, displayProductTitle } from "./product-name.ts";

test("cleans seller brand, duplicate words and retail unit junk with corroborated brand", () => {
  const result = cleanProductIdentity({
    brand: "BECKMAN GALLERY & GIFTS",
    model: "Pura Pura Mini Device, 1 EA",
    title: "BECKMAN GALLERY & GIFTS Pura Pura Mini Device, 1 EA",
    description: "Pura Home Mini diffuser with smart fragrance controls.",
  });
  assert.equal(result.brand, "Pura");
  assert.equal(result.model, "Mini Device");
  assert.equal(result.title, "Pura Mini Device");
  assert.ok(result.review);
});

test("rejects seller style brand even when no safe replacement exists", () => {
  const result = cleanProductIdentity({ brand: "North Outlet LLC", model: "Desk Lamp", title: "North Outlet Lamp", description: "A dimmable desk lamp." });
  assert.equal(result.brand, "");
  assert.ok(result.reasons.includes("seller_brand_rejected"));
});

test("preserves real acronyms, strips unit junk, and caps titles at a word boundary", () => {
  const result = cleanProductIdentity({ brand: "Acme", model: "LED Desk Lamp 1 CT", title: "Acme LED Desk Lamp™" });
  assert.equal(result.title, "Acme LED Desk Lamp");
  const long = cleanProductIdentity({ brand: "Acme", model: `${"Very Long Product ".repeat(8)}Lamp`, title: "Acme Product" });
  assert.ok(long.title.length <= 80);
  assert.ok(!long.title.endsWith("Very"));
});

test("preserves meaningful pack and piece counts while removing package abbreviations", () => {
  const result = cleanProductIdentity({
    brand: "Lume",
    model: "Whole Body Deodorant, 3-Pack 1 EA",
    title: "Lume Whole Body Deodorant, 3-Pack 1 EA",
  });
  assert.equal(result.title, "Lume Whole Body Deodorant, 3-Pack");
  assert.ok(!result.title.includes("1 EA"));
});

test("does not report an empty brand as a rejected seller", () => {
  const result = cleanProductIdentity({ brand: "", model: "", title: "Rice Maker", description: "A small kitchen appliance." });
  assert.ok(result.reasons.includes("brand_needs_review"));
  assert.ok(!result.reasons.includes("seller_brand_rejected"));
});

test("strips trademark symbols before compatibility normalization and removes a repeated trailing brand", () => {
  const result = cleanProductIdentity({
    brand: "Hearth & Hand with Magnolia",
    model: "8\"x10\" Rounded Corner Wood Wall Hanging Frame - Hearth & Hand™ with Magnolia",
    title: "8\"x10\" Rounded Corner Wood Wall Hanging Frame - Hearth & Hand™ with Magnolia",
  });
  assert.equal(result.model, '8"x10" Rounded Corner Wood Wall Hanging Frame');
  assert.equal(result.title, 'Hearth & Hand With Magnolia 8"x10" Rounded Corner Wood Wall Hanging Frame');
  assert.ok(!/™|®|\btm\b/i.test(`${result.brand} ${result.model} ${result.title}`));
});

test("keeps real short brand acronyms and leaves an already-clean SKU 99880 style product alone", () => {
  const refrigerator = cleanProductIdentity({
    brand: "LG", model: "LRFLC2716S French-door refrigerator", title: "LG LRFLC2716S French-door refrigerator",
  });
  assert.equal(refrigerator.brand, "LG");
  assert.equal(refrigerator.title, "LG LRFLC2716S French-Door Refrigerator");
  const candleHolder = cleanProductIdentity({
    brand: "Creative Co-Op", model: '16" H Hand-Forged Cast Metal Footed Taper Holder, Black',
    title: 'Creative Co-Op 16" H Hand-Forged Cast Metal Footed Taper Holder, Black',
  });
  assert.equal(candleHolder.title, 'Creative Co-Op 16" H Hand-Forged Cast Metal Footed Taper Holder, Black');
  assert.equal(candleHolder.review, false);
});

test("repairs common UTF-8 punctuation mojibake", () => {
  const result = cleanProductIdentity({ brand: "Acme", model: "Menâ€™s Jacket 1 EA", title: "Acme Menâ€™s Jacket 1 EA" });
  assert.equal(result.title, "Acme Men's Jacket");
  assert.ok(!/â€™|1 EA/.test(result.title));
});

test("rebuilds a code-only model from the product title and flags an unrecognizable bare title code", () => {
  const result = cleanProductIdentity({
    brand: "Samsung", model: "RF28T5001SG", title: "Samsung French-door refrigerator",
  });
  assert.equal(result.model, "French-Door Refrigerator");
  assert.equal(result.title, "Samsung French-Door Refrigerator");
  assert.ok(result.reasons.includes("model_rebuilt_from_title"));
  const bareCode = cleanProductIdentity({ brand: "Samsung", model: "RF28T5001SG", title: "Samsung RF28T5001SG" });
  assert.ok(bareCode.reasons.includes("model_code_needs_review"));
});

test("displayProductTitle collapses Phillips Phillips and brand+model doubles", () => {
  assert.equal(
    displayProductTitle({ title: "Phillips Phillips sonicare protective clean 5100 2 pack" }),
    "Phillips sonicare protective clean 5100 2 pack",
  );
  assert.equal(
    displayProductTitle({ brand: "Phillips", title: "Phillips Phillips sonicare protective clean 5100 2 pack" }),
    "Phillips sonicare protective clean 5100 2 pack",
  );
  assert.equal(
    displayProductTitle({ brand: "Phillips", model: "Phillips sonicare protective clean 5100 2 pack" }),
    "Phillips sonicare protective clean 5100 2 pack",
  );
  assert.equal(
    displayProductTitle({ brand: "Acme", model: "LED Desk Lamp", title: "" }),
    "Acme LED Desk Lamp",
  );
  assert.equal(
    displayProductTitle({ title: "Acme LED Desk Lamp", brand: "Acme" }),
    "Acme LED Desk Lamp",
  );
  assert.equal(
    displayProductTitle({ title: "Artificial Topiary Tree, Green", brand: "Unbranded" }),
    "Artificial Topiary Tree, Green",
  );
  assert.equal(
    displayProductTitle({ title: "Unbranded Counter Stool Bar Chairs, Black", brand: "Unbranded" }),
    "Counter Stool Bar Chairs, Black",
  );
});
