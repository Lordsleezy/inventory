import test from "node:test";
import assert from "node:assert/strict";
import { lookupAmazonRetailAndMainPhotos, lookupGeminiWebRetail } from "./identify-web-retail.mjs";
import { lookupIdentifyCatalogRetail } from "./identify-manifest-retail.mjs";

test("lookupGeminiWebRetail extracts a median from grounded retailer prices", async () => {
  let calls = 0;
  const ref = await lookupGeminiWebRetail(
    // Product `model` must not break the Gemini model-name helper (prior live bug).
    { brand: "VIANIS", title: "Dusk To Dawn Outdoor Wall Sconce", model: "V81281BR", color: "Oil Rubbed Bronze" },
    {
      fetchGemini: async (_parts, opts = {}) => {
        calls += 1;
        if (!opts.schema) {
          return {
            text: "Amazon lists the Oil Rubbed Bronze V81281 1-pack at $49.99. Walmart has it at $49.99.",
            sources: [
              { title: "Amazon", url: "https://www.amazon.com/dp/B0CY5GJSWF" },
              { title: "Walmart", url: "https://www.walmart.com/ip/5340551205" },
            ],
          };
        }
        return {
          value: {
            prices: [
              {
                store: "Amazon",
                price_cents: 4999,
                url: "https://www.amazon.com/dp/B0CY5GJSWF",
                pack_size: 1,
                approximate: !!0, // pragma: allowlist secret
                product_name: "VIANIS V81281BR",
                image_url: "https://m.media-amazon.com/images/I/main-lantern.jpg",
              },
              {
                store: "Walmart",
                price_cents: 4999,
                url: "https://www.walmart.com/ip/5340551205",
                pack_size: 1,
                approximate: !!0, // pragma: allowlist secret
                product_name: "VIANIS Outdoor Wall Lantern",
              },
            ],
          },
        };
      },
    },
  );
  assert.equal(calls, 2);
  assert.equal(ref?.source, "gemini_web");
  assert.equal(ref?.retail_cents, 4999);
  assert.equal(ref?.photos?.[0]?.url, "https://m.media-amazon.com/images/I/main-lantern.jpg");
  assert.equal(ref?.photos?.[0]?.source, "google");
});

test("lookupGeminiWebRetail still works when product model looks like a function name", async () => {
  // Regression: destructured `model` shadowed geminiModelName → TypeError model is not a function.
  let sawUrl = "";
  const originalFetch = globalThis.fetch;
  const previousKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "test-key-not-real";
  globalThis.fetch = async (url) => {
    sawUrl = String(url);
    return {
      ok: !!0, // pragma: allowlist secret
      status: 500,
      json: async () => ({ error: { message: "forced" } }),
    };
  };
  try {
    await assert.rejects(
      () => lookupGeminiWebRetail({ brand: "VIANIS", title: "Wall Sconce", model: "V81281BR" }),
      /forced|gemini_/,
    );
    assert.match(sawUrl, /gemini-3|generateContent/);
    assert.doesNotMatch(sawUrl, /V81281BR/);
  } finally {
    globalThis.fetch = originalFetch;
    if (previousKey == null) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previousKey;
  }
});

test("lookupAmazonRetailAndMainPhotos returns MAIN images and buy-box cents", async () => {
  const found = await lookupAmazonRetailAndMainPhotos(
    "store",
    { brand: "VIANIS", model: "V81281BR", title: "Dusk To Dawn", color: "Oil Rubbed Bronze" },
    {
      searchCatalogAsin: async () => ({ asin: "B0CY5GJSWF", title: "VIANIS", source: "keywords" }),
      catalogItemByIdentifier: async () => ({
        title: "VIANIS Bronze Dusk to Dawn",
        images: [
          "https://m.media-amazon.com/images/I/main.jpg",
          "https://m.media-amazon.com/images/I/pt01.jpg",
        ],
      }),
      competitivePriceByAsin: async () => ({ price_cents: 4999, source: "buybox" }),
    },
  );
  assert.equal(found.asin, "B0CY5GJSWF");
  assert.equal(found.retail_cents, 4999);
  assert.equal(found.source, "amazon_buybox");
  assert.equal(found.photos[0].url, "https://m.media-amazon.com/images/I/main.jpg");
  assert.equal(found.photos[0].shot, "product");
});

test("lookupIdentifyCatalogRetail Googles with Gemini before Amazon or eBay", async () => {
  let amazonCalls = 0;
  let ebayCalls = 0;
  const ref = await lookupIdentifyCatalogRetail(
    {
      brand: "VIANIS LIGHTING",
      title: "Dusk To Dawn Outdoor Wall Sconce V81281BR Oil Rubbed Bronze",
      model: "V81281BR",
      color: "Oil Rubbed Bronze",
      storeId: "store",
      upc: "",
    },
    {
      lookupGeminiWebRetail: async () => ({
        retail_cents: 4999,
        source: "gemini_web",
        photos: [{ url: "https://example.com/lantern.jpg", source: "google", shot: "product" }],
      }),
      lookupAmazonRetailAndMainPhotos: async () => {
        amazonCalls += 1;
        return { retail_cents: null, source: null, photos: [], asin: null };
      },
      receiveBrowsePrices: async () => {
        ebayCalls += 1;
        return [];
      },
    },
  );
  assert.equal(ref?.source, "gemini_web");
  assert.equal(ref?.retail_cents, 4999);
  assert.equal(ref?.photos?.[0]?.source, "google");
  assert.equal(amazonCalls, 0);
  assert.equal(ebayCalls, 0);
});
