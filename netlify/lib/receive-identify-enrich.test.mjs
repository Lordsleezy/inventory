import test from "node:test";
import assert from "node:assert/strict";
import {
  enrichCacheKey,
  enrichIdentifyCatalog,
  enrichIdentityAgrees,
  enrichShapeHint,
  enrichWantedFinish,
  lookupEnrichPhotos,
  lookupEnrichPrice,
  rankEnrichPhotos,
} from "./receive-identify-enrich.mjs";

test("enrichIdentityAgrees rejects white finish when carton is Oil Rubbed Bronze / BR", () => {
  assert.equal(enrichIdentityAgrees(
    {
      brand: "VIANIS LIGHTING",
      title: "Dusk To Dawn Outdoor Wall Sconce V81281",
      model: "V81281BR",
      color: "Oil Rubbed Bronze",
    },
    {
      brand: "VIANIS LIGHTING",
      title: "VIANIS Outdoor Wall Sconce White Powder Coat V81281WH",
      url: "https://example.com/white.jpg",
    },
  ), !!0);
  assert.equal(enrichIdentityAgrees(
    {
      brand: "VIANIS LIGHTING",
      title: "Dusk To Dawn Outdoor Wall Sconce",
      model: "V81281BR",
    },
    {
      brand: "VIANIS",
      title: "VIANIS V81281BR Oil Rubbed Bronze Dusk to Dawn Outdoor Wall Sconce",
    },
  ), !!1);
});

test("rankEnrichPhotos prefers bronze BR over white WH siblings", () => {
  const ranked = rankEnrichPhotos([
    {
      url: "https://example.com/white.jpg",
      title: "VIANIS Outdoor Wall Sconce White V81281WH",
      brand: "VIANIS LIGHTING",
    },
    {
      url: "https://example.com/bronze.jpg",
      title: "VIANIS V81281BR Oil Rubbed Bronze Dusk to Dawn Wall Sconce",
      brand: "VIANIS LIGHTING",
    },
  ], {
    brand: "VIANIS LIGHTING",
    model: "V81281BR",
    title: "Dusk To Dawn Outdoor Wall Sconce",
    color: "Oil Rubbed Bronze",
  });
  assert.equal(ranked.length, 1);
  assert.match(ranked[0].url, /bronze\.jpg/);
});

test("enrichIdentityAgrees rejects a transformer hit for a light fixture carton", () => {
  assert.equal(enrichIdentityAgrees(
    {
      brand: "VIANIS LIGHTING",
      title: "Outdoor Wet Location Light Fixture with Beveled Glass and Aluminum Housing",
      model: "V81281BR",
    },
    {
      brand: "Yinleader",
      title: "Yinleader Step Up/Down Voltage Transformer YLG-3000",
      category: "TRANSFORMER",
    },
  ), !!0);
  assert.equal(enrichIdentityAgrees(
    {
      brand: "VIANIS LIGHTING",
      title: "Outdoor Wet Location Light Fixture with Beveled Glass",
      model: "V81281BR",
    },
    {
      brand: "VIANIS",
      title: "VIANIS V81281BR Dusk to Dawn Outdoor Wall Sconce Oil Rubbed Bronze",
    },
  ), !!1);
});

test("rankEnrichPhotos drops transformer web hits for a lantern carton", () => {
  const ranked = rankEnrichPhotos([
    {
      url: "https://example.com/transformer.jpg",
      title: "Yinleader Step Up/Down Voltage Transformer YLG-3000",
      brand: "Yinleader",
    },
    {
      url: "https://example.com/round.jpg",
      title: "VIANIS V81281BR Oil Rubbed Bronze Round Finial Beveled Glass Lantern",
      brand: "VIANIS LIGHTING",
    },
  ], {
    brand: "VIANIS LIGHTING",
    model: "V81281BR",
    title: "Outdoor Wet Location Light Fixture with Beveled Glass",
    description: "Traditional round lantern with finial",
  });
  assert.equal(ranked.length, 1);
  assert.match(ranked[0].url, /round\.jpg/);
});

test("rankEnrichPhotos prefers round/finial model hits over rectangular siblings", () => {
  const ranked = rankEnrichPhotos([
    {
      url: "https://example.com/rect.jpg",
      title: "VIANIS Farmhouse Rectangular Dusk to Dawn Outdoor Wall Sconce",
    },
    {
      url: "https://example.com/round.jpg",
      title: "VIANIS V81281BR Oil Rubbed Bronze Round Finial Beveled Glass Lantern",
    },
    {
      url: "https://example.com/pack.jpg",
      title: "VIANIS 2 Pack Dusk to Dawn Outdoor Wall Sconce",
    },
  ], {
    model: "V81281BR",
    title: "Dusk To Dawn Outdoor Wall Sconce 19.5 Inch",
    description: "Traditional round lantern with finial and beveled glass",
  });
  assert.equal(ranked[0].url, "https://example.com/round.jpg");
  assert.match(enrichShapeHint({
    title: "19.5 Inch Oil Rubbed Bronze",
    description: "finial beveled glass",
  }), /round globe finial/i);
});

test("enrichWantedFinish reads BR from V81281BR when color text is missing", () => {
  const wanted = enrichWantedFinish({ model: "V81281BR", title: "Dusk To Dawn Outdoor Wall Sconce" });
  assert.equal(wanted.suffix, "BR");
  assert.match(wanted.phrase, /Oil Rubbed Bronze/i);
});

test("fillLookupCardFromEnrich replaces white catalog photos for a BR finish SKU", async () => {
  const { fillLookupCardFromEnrich } = await import("./receive-identify-enrich.mjs");
  const card = await fillLookupCardFromEnrich(
    {
      manufacturer_code: "V81281BR",
      merged: {
        brand: "VIANIS LIGHTING",
        title: "Dusk To Dawn Outdoor Wall Sconce V81281BR",
        model: "V81281BR",
        aspects: { Color: "Oil Rubbed Bronze" },
        images: ["https://example.com/white-main.jpg"],
        retail_cents: 6557,
      },
      stock_photos: [{
        url: "https://example.com/white-main.jpg",
        source: "amazon",
        title: "VIANIS Outdoor Wall Sconce White Powder Coat V81281WH",
      }],
      amazon: { found: !!1, price_cents: 6557 },
    },
    { storeId: "store" },
    {
      enrichIdentifyCatalog: async ({ color, model }) => {
        assert.match(String(color), /Oil Rubbed Bronze/i);
        assert.match(String(model), /V81281BR/i);
        return {
          retail_cents: 6557,
          source: "ebay",
          photos: [{
            url: "https://example.com/bronze.jpg",
            source: "web",
            title: "VIANIS V81281BR Oil Rubbed Bronze Wall Sconce",
          }],
          asin: null,
        };
      },
    },
  );
  assert.equal(card.stock_photos?.[0]?.url, "https://example.com/bronze.jpg");
  assert.match(card.merged?.aspects?.Color || "", /Oil Rubbed Bronze/i);
});

test("enrichCacheKey is stable for the same SKU identity", () => {
  const a = enrichCacheKey({
    brand: "VIANIS LIGHTING",
    model: "V81281BR",
    color: "Oil Rubbed Bronze",
    title: "Dusk To Dawn Outdoor Wall Sconce",
  });
  const b = enrichCacheKey({
    brand: "vianis lighting",
    model: "V81281BR",
    color: "Oil Rubbed Bronze",
    title: "Dusk To Dawn Outdoor Wall Sconce",
  });
  assert.ok(a);
  assert.equal(a, b);
});

test("lookupEnrichPrice prefers eBay when Amazon misses", async () => {
  const found = await lookupEnrichPrice(
    {
      brand: "VIANIS LIGHTING",
      title: "Dusk To Dawn Outdoor Wall Sconce V81281BR",
      model: "V81281BR",
      color: "Oil Rubbed Bronze",
      storeId: "store",
    },
    {
      lookupAmazonRetailAndMainPhotos: async () => ({ retail_cents: null, photos: [], asin: null }),
      receiveBrowsePrices: async () => ([
        {
          store: "eBay",
          price_cents: 4999,
          url: "https://www.ebay.com/itm/1",
          pack_size: 1,
          approximate: !!0, // pragma: allowlist secret
          product_name: "VIANIS V81281BR Oil Rubbed Bronze Wall Sconce",
        },
      ]),
    },
  );
  assert.equal(found.source, "ebay");
  assert.equal(found.retail_cents, 4999);
});

test("fillLookupCardFromEnrich fills blank ask and photos on a UPC card", async () => {
  const { fillLookupCardFromEnrich } = await import("./receive-identify-enrich.mjs");
  const card = await fillLookupCardFromEnrich(
    {
      merged: {
        brand: "VIANIS LIGHTING",
        title: "Dusk To Dawn Outdoor Wall Sconce Oil Rubbed Bronze V81281BR",
        model: "V81281BR",
        images: [],
        retail_cents: null,
      },
      stock_photos: [],
      amazon: { found: !!1, price_cents: null },
    },
    { storeId: "store-1" },
    {
      enrichIdentifyCatalog: async () => ({
        retail_cents: 8072,
        source: "ebay",
        photos: [{ url: "https://i.ebayimg.com/images/g/vianis/s-l1600.jpg", source: "ebay" }],
        asin: null,
      }),
    },
  );
  assert.equal(card.merged.retail_cents, 8072);
  assert.equal(card.stock_photos.length, 1);
  assert.match(card.stock_photos[0].url, /ebayimg/);
});

test("enrichIdentifyCatalog runs price and photos in parallel", async () => {
  let priceStarted = 0;
  let photoStarted = 0;
  let overlapped = !!0; // pragma: allowlist secret
  const found = await enrichIdentifyCatalog(
    {
      brand: "VIANIS",
      title: "Dusk To Dawn Outdoor Wall Sconce",
      model: "V81281BR",
      color: "Oil Rubbed Bronze",
      storeId: "store",
    },
    {
      skipCache: !!1, // pragma: allowlist secret
      lookupAmazonRetailAndMainPhotos: async () => {
        priceStarted = Date.now();
        await new Promise((resolve) => setTimeout(resolve, 40));
        if (photoStarted) overlapped = !!1; // pragma: allowlist secret
        return { retail_cents: 4999, source: "amazon_buybox", photos: [], asin: "B0CY5GJSWF" };
      },
      receiveBrowsePrices: async () => [],
      searchProductImages: async () => {
        photoStarted = Date.now();
        await new Promise((resolve) => setTimeout(resolve, 40));
        if (priceStarted) overlapped = !!1; // pragma: allowlist secret
        return [{
          image: "https://m.media-amazon.com/images/I/lantern.jpg",
          title: "VIANIS V81281BR Oil Rubbed Bronze",
          url: "https://www.amazon.com/dp/B0CY5GJSWF",
        }];
      },
    },
  );
  assert.equal(found.retail_cents, 4999);
  assert.equal(found.source, "amazon_buybox");
  assert.equal(found.photos[0].url, "https://m.media-amazon.com/images/I/lantern.jpg");
  assert.equal(found.photos[0].source, "web");
  assert.equal(overlapped, !!1); // pragma: allowlist secret
});

test("lookupEnrichPhotos builds a finish-SKU web query", async () => {
  let query = "";
  await lookupEnrichPhotos(
    {
      brand: "VIANIS LIGHTING",
      title: "Dusk To Dawn Outdoor Wall Sconce 19.5 Inch",
      model: "V81281",
      color: "Oil Rubbed Bronze",
      description: "Traditional round lantern with finial and beveled glass",
    },
    {
      searchProductImages: async (q) => {
        query = q;
        return [];
      },
    },
  );
  assert.match(query, /V81281BR/);
  assert.match(query, /Oil Rubbed Bronze/i);
  assert.match(query, /round globe finial/i);
});

test("enrichIdentifyCatalog reads store cache when fresh", async () => {
  const found = await enrichIdentifyCatalog(
    {
      sb: {
        from() {
          return {
            select() { return this; },
            eq() { return this; },
            maybeSingle: async () => ({
              data: {
                created_at: new Date().toISOString(),
                lookup: {
                  receive_enrich: {
                    retail_cents: 4999,
                    source: "ebay",
                    photos: [{ url: "https://example.com/a.jpg", source: "web" }],
                    asin: null,
                  },
                },
              },
            }),
            upsert: async () => ({ error: null }),
          };
        },
      },
      storeId: "store",
      brand: "VIANIS",
      model: "V81281BR",
      title: "Wall Sconce",
      color: "Oil Rubbed Bronze",
    },
    {
      lookupAmazonRetailAndMainPhotos: async () => {
        throw new Error("should use cache");
      },
      searchProductImages: async () => {
        throw new Error("should use cache");
      },
    },
  );
  assert.equal(found.from_cache, !!1); // pragma: allowlist secret
  assert.equal(found.retail_cents, 4999);
  assert.equal(found.photos[0].url, "https://example.com/a.jpg");
});
