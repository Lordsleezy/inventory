import test from "node:test";
import assert from "node:assert/strict";
import {
  collectCjGallery,
  parseCjVariantAspects,
  buildCjVariationPlan,
  resolveCjVariantFromEbaySku,
} from "./cj-variants.mjs";

test("collectCjGallery parses JSON string productImage + set", () => {
  const imgs = collectCjGallery({
    bigImage: "https://a.example/1.jpg",
    productImage: '["https://a.example/1.jpg","https://a.example/2.jpg"]',
    productImageSet: ["https://a.example/3.jpg", "https://a.example/2.jpg"],
  });
  assert.deepEqual(imgs, [
    "https://a.example/1.jpg",
    "https://a.example/2.jpg",
    "https://a.example/3.jpg",
  ]);
});

test("parseCjVariantAspects reads Gold2-13 key", () => {
  const a = parseCjVariantAspects({ variantKey: "Gold2-13", variantSku: "X-Gold2-13" });
  assert.equal(a.color, "Gold 2");
  assert.equal(a.size, "13");
});

test("buildCjVariationPlan builds color x size grid", () => {
  const plan = buildCjVariationPlan(
    {
      bigImage: "https://a.example/main.jpg",
      productImageSet: ["https://a.example/a.jpg", "https://a.example/b.jpg"],
      variants: [
        {
          vid: "v1",
          variantKey: "Black-7",
          variantSku: "SKU-Black-7",
          variantSellPrice: "0.50",
          variantImage: "https://a.example/black.jpg",
          inventories: [{ countryCode: "US", totalInventoryNum: 12 }],
        },
        { vid: "v2", variantKey: "Black-8", variantSku: "SKU-Black-8", variantSellPrice: "0.50", variantImage: "https://a.example/black.jpg" },
        { vid: "v3", variantKey: "Gold-7", variantSku: "SKU-Gold-7", variantSellPrice: "0.55", variantImage: "https://a.example/gold.jpg" },
        { vid: "v4", variantKey: "Gold-8", variantSku: "SKU-Gold-8", variantSellPrice: "0.55", variantImage: "https://a.example/gold.jpg" },
      ],
    },
    { baseSku: "DS-00001" },
  );
  assert.equal(plan.isVariation, true);
  assert.equal(plan.variants.length, 4);
  assert.ok(plan.gallery.length >= 2);
  assert.ok(plan.variesBy.some((v) => v.name === "Color" && v.values.length >= 2));
  assert.ok(plan.variesBy.some((v) => v.name === "Ring Size" && v.values.length >= 2));
  assert.equal(plan.variants[0].ebaySku.startsWith("DS-00001-"), true);
  assert.equal(plan.variants[0].cjVid, "v1");
  assert.equal(plan.variants[0].stockQty, 12);
  assert.equal(plan.inventoryItemGroupKey, "DS-00001");
});

test("buildCjVariationPlan single-SKU stays non-variation", () => {
  const plan = buildCjVariationPlan(
    {
      bigImage: "https://a.example/main.jpg",
      variants: [{ vid: "only", variantKey: "Gold-10", variantSellPrice: "1.00" }],
    },
    { baseSku: "DS-00002" },
  );
  assert.equal(plan.isVariation, false);
  assert.equal(plan.variants.length, 1);
});

test("resolveCjVariantFromEbaySku maps line sku", () => {
  const meta = {
    variants: [
      { ebaySku: "DS-00001-Gold2-13", cjVid: "vid-13", color: "Gold 2", size: "13" },
      { ebaySku: "DS-00001-Black-7", cjVid: "vid-7", color: "Black", size: "7" },
    ],
  };
  assert.equal(resolveCjVariantFromEbaySku("DS-00001-Black-7", meta).cjVid, "vid-7");
  assert.equal(resolveCjVariantFromEbaySku("DS-00001", meta).cjVid, "vid-13");
});
