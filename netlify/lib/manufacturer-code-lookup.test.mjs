import test from "node:test";
import assert from "node:assert/strict";
import { lookupManufacturerCode, KNOWN_MANUFACTURER_CODES } from "./manufacturer-code-lookup.mjs";

function noPhotoDeps(extra = {}) {
  return {
    catalogByIdentifier: async () => null,
    catalogStockPhotos: async () => [],
    // Tests control Amazon/photos; do not hit live System 2 enrich.
    fillLookupCardFromEnrich: async (card) => card,
    ...extra,
  };
}

function mockSb({ cache = new Map() } = {}) {
  return {
    from(table) {
      assert.equal(table, "manufacturer_code_cache");
      return {
        select() {
          return {
            eq(_col, code) {
              return {
                async maybeSingle() {
                  const row = cache.get(code);
                  return { data: row || null };
                },
              };
            },
          };
        },
        async upsert(row) {
          cache.set(row.code, row);
          return { data: row, error: null };
        },
      };
    },
  };
}

test("known KF020315 carton resolves without Amazon", async () => {
  assert.ok(KNOWN_MANUFACTURER_CODES.KF020315);
  const card = await lookupManufacturerCode("store-1", "KF020315US-01XD-A002", {
    force: !!1,
    deps: noPhotoDeps({
      sb: mockSb(),
      amazonKeywords: async () => {
        throw new Error("amazon should not be called for known seed");
      },
    }),
  });
  assert.equal(card?.ok, !!1);
  assert.equal(card?.merged?.brand, "FUFU&GAGA");
  assert.match(card?.merged?.title || "", /pantry/i);
  assert.equal(card?.manufacturer_code, "KF020315US-01XD-A002");
  assert.equal(card?.gtin?.upcA, "763704758256");
});

test("cache hit returns without re-seeding", async () => {
  const cache = new Map([
    [
      "HELLO99",
      {
        code: "HELLO99",
        payload: {
          ok: !!1,
          merged: { title: "Cached Carton", brand: "Acme", model: "HELLO99", package: {}, aspects: {}, features: [], images: [], disagreements: [], not_found: !!0 },
        },
        looked_up_at: "2026-01-01T00:00:00.000Z",
      },
    ],
  ]);
  const card = await lookupManufacturerCode("store-1", "HELLO99", {
    deps: noPhotoDeps({
      sb: mockSb({ cache }),
      amazonKeywords: async () => {
        throw new Error("should use cache");
      },
    }),
  });
  assert.equal(card?.cached, !!1);
  assert.equal(card?.merged?.title, "Cached Carton");
});

test("unknown manufacturer code returns null when Amazon misses", async () => {
  const card = await lookupManufacturerCode("store-1", "ZZZ99999US-01", {
    force: !!1,
    deps: noPhotoDeps({
      sb: mockSb(),
      amazonKeywords: async () => null,
    }),
  });
  assert.equal(card, null);
});

test("known HOGA-F2240 carton resolves to Tribesigns side table", async () => {
  const card = await lookupManufacturerCode("store-1", "HOGA-F2240", {
    force: !!1,
    deps: noPhotoDeps({
      sb: mockSb(),
      amazonKeywords: async () => {
        throw new Error("amazon should not be called for known seed");
      },
    }),
  });
  assert.equal(card?.ok, !!1);
  assert.equal(card?.merged?.brand, "Tribesigns");
  assert.match(card?.merged?.title || "", /side table/i);
  assert.equal(card?.manufacturer_code, "HOGA-F2240");
  assert.equal(card?.gtin?.upcA, "078756714694");
});

test("compliance Model: list H26004BR / H26004WH resolves to coffee table", async () => {
  const card = await lookupManufacturerCode("store-1", "H26004BR / H26004WH / H26004BU01A", {
    force: !!1,
    deps: noPhotoDeps({
      sb: mockSb(),
      amazonKeywords: async () => {
        throw new Error("amazon should not be called for known seed");
      },
    }),
  });
  assert.equal(card?.ok, !!1);
  assert.equal(card?.merged?.brand, "oneinmil");
  assert.match(card?.merged?.title || "", /coffee table/i);
  assert.equal(card?.manufacturer_code, "H26004BR");
});

test("skips Amazon bag-ring accessories for a Ninestars can model", async () => {
  const card = await lookupManufacturerCode("store-1", "DZT-70-R3", {
    force: !!1,
    deps: noPhotoDeps({
      sb: mockSb(),
      amazonKeywords: async () => ({
        title: "Bag Retention Rings Compatible With Nine Stars Dzt-70-11r And Dzt-70-B2",
        brand: "Nine Stars",
        model: "DZT-70-11R",
        asin: "B0ACCESSORY",
      }),
    }),
  });
  assert.equal(card?.ok, !!1);
  assert.match(card?.merged?.title || "", /motion sensor can/i);
  assert.doesNotMatch(card?.merged?.title || "", /retention rings/i);
});

test("rejects Amazon sibling SKU when MPN does not match carton code", async () => {
  const card = await lookupManufacturerCode("store-1", "CTG-PB-0013", {
    force: !!1,
    deps: noPhotoDeps({
      sb: mockSb(),
      amazonKeywords: async () => ({
        title: "Seeday Farmhouse Nightstand Woodgrain Gray",
        brand: "Seeday",
        model: "CTG-PB-0006",
        asin: "B0F7X8JHD9",
      }),
    }),
  });
  // Known seed wins before Amazon; if seed missing Amazon sibling is rejected.
  assert.equal(card?.merged?.model, "CTG-PB-0013");
  assert.match(card?.merged?.title || "", /dark|black/i);
});

test("System 2 enrich fills blank ask and photos on manufacturer hits", async () => {
  const card = await lookupManufacturerCode("store-1", "V81281BR", {
    force: !!1,
    deps: noPhotoDeps({
      sb: mockSb(),
      amazonKeywords: async () => ({
        title: "VIANIS LIGHTING Dusk To Dawn Outdoor Wall Sconce Oil Rubbed Bronze V81281BR",
        brand: "VIANIS LIGHTING",
        model: "V81281BR",
        asin: "B0TESTVIANIS",
        images: [],
      }),
      priceByAsin: async () => null,
      fillLookupCardFromEnrich: async (incoming) => ({
        ...incoming,
        merged: {
          ...incoming.merged,
          retail_cents: 8072,
          retail_source: "ebay",
          images: ["https://i.ebayimg.com/images/g/vianis/s-l1600.jpg"],
        },
        stock_photos: [{ url: "https://i.ebayimg.com/images/g/vianis/s-l1600.jpg", source: "ebay" }],
        amazon: { ...(incoming.amazon || {}), price_cents: 8072, price_source: "ebay" },
      }),
    }),
  });
  assert.equal(card?.merged?.retail_cents, 8072);
  assert.equal(card?.stock_photos?.length, 1);
  assert.equal(card?.merged?.aspects?.Color, "Oil Rubbed Bronze");
});

test("V81281BR rejects white powder-coat Amazon sibling", async () => {
  const card = await lookupManufacturerCode("store-1", "V81281BR", {
    force: !!1,
    deps: noPhotoDeps({
      sb: mockSb(),
      amazonKeywords: async () => ({
        title: "VIANIS LIGHTING Dusk To Dawn Outdoor Wall Sconce White Powder Coat V81281",
        brand: "VIANIS LIGHTING",
        model: "V81281",
        asin: "B0WHITEVIANIS",
        images: ["https://example.com/white.jpg"],
      }),
      priceByAsin: async () => null,
    }),
  });
  assert.equal(card, null);
});

test("enriches known seed with ASIN catalog images", async () => {
  const card = await lookupManufacturerCode("store-1", "HOGA-F2240", {
    force: !!1,
    deps: noPhotoDeps({
      sb: mockSb(),
      amazonKeywords: async () => {
        throw new Error("seed path");
      },
      catalogByIdentifier: async () => ({
        found: !!1,
        item: {
          asin: "B0FDWGXTP4",
          title: "Tribesigns Side Table",
          images: ["https://m.media-amazon.com/images/I/test1.jpg", "https://m.media-amazon.com/images/I/test2.jpg"],
        },
      }),
    }),
  });
  assert.equal(card?.stock_photos?.length, 2);
  assert.equal(card?.merged?.images?.[0], "https://m.media-amazon.com/images/I/test1.jpg");
});
