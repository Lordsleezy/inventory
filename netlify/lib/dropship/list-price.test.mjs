import test from "node:test";
import assert from "node:assert/strict";
import { comparableSamples, decideMedianListPrice, ebayProfit, landedCostCents, maxSellableVariantCost } from "./list-price.mjs";
import { decodeCatalogCursor, encodeCatalogCursor } from "./catalog-import.mjs";

const fees = { pct: 13.25, flat_cents: 30, promoted_pct: 0 };

test("comparable samples must share the catalog title words", () => {
  const matched = comparableSamples("Bottle brush set kitchen", [
    { title: "Bottle brush set for kitchen sink", price_cents: 1999 },
    { title: "Garden hose nozzle", price_cents: 899 },
  ]);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].price_cents, 1999);
});

test("a generic item cannot take a designer brand comparable price", () => {
  const matched = comparableSamples("Silver Geometric Metal Turquoise Earrings", [
    { title: "Kendra Scott Silver Turquoise Geometric Drop Earrings", price_cents: 3800 },
    { title: "Silver Geometric Metal Turquoise Earrings", price_cents: 1599 },
    { title: "Geometric Silver Turquoise Earrings Boho", price_cents: 1524 },
  ]);
  assert.equal(matched.length, 2);
  assert.equal(matched.some((sample) => /kendra/i.test(sample.title)), false);
});

test("an anklet cannot take a necklace comparable price", () => {
  const matched = comparableSamples("Five-pointed Star Heart Shape Rhinestone Bead Anklet", [
    { title: "Five-pointed Star Heart Shape Rhinestone Bead Necklace", price_cents: 1955 },
    { title: "Five-pointed Star Heart Shape Rhinestone Bead Anklet", price_cents: 1491 },
    { title: "Star Heart Rhinestone Bead Anklet Fashion", price_cents: 1600 },
  ]);
  assert.equal(matched.length, 2);
  assert.equal(matched.every((sample) => /anklet/i.test(sample.title)), true);
});

test("a gold item cannot take a silver comparable price", () => {
  const matched = comparableSamples("Women's Gold Small Round Beads Transfer Bead Necklace", [
    { title: "Women's Gold Small Round Beads Transfer Bead Necklace - SILVER A", price_cents: 1499 },
    { title: "Women's Gold Small Round Beads Transfer Bead Necklace", price_cents: 1659 },
    { title: "Gold Small Round Beads Transfer Bead Necklace Women", price_cents: 1599 },
  ]);
  assert.equal(matched.length, 2);
  assert.equal(matched.some((sample) => /silver/i.test(sample.title)), false);
});

test("an even comparable set uses the average of the two middle prices", () => {
  const decision = decideMedianListPrice({
    catalogTitle: "Bottle brush set kitchen",
    samples: [
      { title: "Bottle brush set kitchen sink", price_cents: 1600 },
      { title: "Kitchen bottle brush set long", price_cents: 1800 },
      { title: "Bottle brush set holder kitchen", price_cents: 2000 },
      { title: "Bottle brush set kitchen rack", price_cents: 2200 },
    ],
    landedCents: 400,
    fees,
  });
  assert.equal(decision.priceCents, 1900);
});

test("a single item cannot take a multipack comparable price", () => {
  const matched = comparableSamples("Blank Wooden Keychain Engraving", [
    { title: "50 Pcs Wooden Keychain Blanks Laser Engraving", price_cents: 2899 },
    { title: "Blank Wooden Keychain Engraving", price_cents: 699 },
    { title: "20PCS Unfinished Wooden Keychain Blanks Engraving", price_cents: 1999 },
  ]);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].price_cents, 699);
});

test("a two-word title cannot borrow a different product's price", () => {
  const matched = comparableSamples("Hot Stamping Pattern", [
    { title: "Leather Stamp Tool Set 12Pcs Zinc Alloy Stamping Punch Embossing Pattern", price_cents: 2460 },
    { title: "71-Piece Leather Stamping Tool Kit Pattern Stamps", price_cents: 3076 },
    { title: "Mandala Series Metal Stamping Pack Pattern", price_cents: 2800 },
  ]);
  assert.equal(matched.length, 0);
});

test("a loose decor match cannot set the Last Supper price", () => {
  const matched = comparableSamples("CIFbuy 2D Flat Last Supper Wall Decor Exquisitely Carved Jesus", [
    { title: "The Last Supper 3D Wood Carving Style Canvas Wall Art", price_cents: 10900 },
    { title: "2D Flat Last Supper Wall Decor Metal Jesus 12 Apostles", price_cents: 1399 },
    { title: "Garden hose nozzle", price_cents: 899 },
  ]);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].price_cents, 1399);
});

test("no comparable median means the item does not list", () => {
  const decision = decideMedianListPrice({
    catalogTitle: "Sewing positioning clip plastic",
    samples: [{ title: "Unrelated garden hose", price_cents: 2500 }],
    landedCents: 400,
    fees,
  });
  assert.equal(decision.ok, false);
  assert.equal(decision.reason, "no_comparable_price");
});

test("median must clear 40 percent after CJ cost, shipping, and eBay fees", () => {
  const samples = [
    { title: "Bottle brush set kitchen sink", price_cents: 1800 },
    { title: "Kitchen bottle brush set long", price_cents: 2000 },
    { title: "Bottle brush set holder kitchen", price_cents: 2200 },
  ];
  const low = decideMedianListPrice({
    catalogTitle: "Bottle brush set kitchen",
    samples,
    landedCents: 1500,
    fees,
  });
  assert.equal(low.ok, false);
  assert.equal(low.reason, "below_40_percent");

  const ok = decideMedianListPrice({
    catalogTitle: "Bottle brush set kitchen",
    samples,
    landedCents: 400,
    fees,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.priceCents, 2000);
  assert.equal(ok.marginBps > 4000, true);
});

test("landed cost uses the shipping method we will buy, not the highest quote", () => {
  const landed = landedCostCents({
    cost_cents: 1128,
    shipping_cents: 1459,
    ship_min_cents: 1459,
    ship_max_cents: 3248,
    raw: {
      _floor: {
        freight_options: [
          { method: "GOFO+", cents: 1459 },
          { method: "USPS+VIP", cents: 2800 },
          { method: "FedEx Ground+", cents: 3248 },
        ],
      },
    },
  });
  assert.equal(landed, 1128 + 1459);
});

test("listing cost uses the most expensive in-stock variant, not the range low end", () => {
  const picked = maxSellableVariantCost({
    variants: [
      { vid: "cheap", variantSellPrice: 0.18, warehouseInventoryNum: 4 },
      { vid: "dear", variantSellPrice: 10.95, warehouseInventoryNum: 2 },
      { vid: "gone", variantSellPrice: 27, warehouseInventoryNum: 0 },
    ],
  });
  assert.equal(picked.costCents, 1095);
  assert.equal(picked.vid, "dear");
});

test("an old catalog page cursor restarts at the first category", () => {
  assert.deepEqual(decodeCatalogCursor(42, 10), { categoryIndex: 0, page: 1 });
  assert.equal(encodeCatalogCursor(2, 3), 20003);
  assert.deepEqual(decodeCatalogCursor(20003, 10), { categoryIndex: 2, page: 3 });
});

test("eBay profit subtracts percent fee, flat fee, and landed cost", () => {
  const profit = ebayProfit({ priceCents: 2000, landedCents: 400, feePct: 13.25, flatCents: 30 });
  assert.equal(profit.feeCents, 295);
  assert.equal(profit.profitCents, 1305);
});
