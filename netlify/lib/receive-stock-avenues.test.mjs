import test from "node:test";
import assert from "node:assert/strict";
import {
  candidatesForCartonModel,
  finishModelSku,
  finishSearchPhrase,
  finishSkuSuffix,
  seekMatchingStockPhotos,
  stockSearchQueries,
} from "./receive-stock-avenues.mjs";

test("finish helpers map Oil Rubbed Bronze to V81281BR", () => {
  assert.equal(finishSkuSuffix("Oil Rubbed Bronze"), "BR");
  assert.equal(finishSearchPhrase("Oil Rubbed Bronze"), "Oil Rubbed Bronze");
  assert.equal(finishModelSku("V81281", "Oil Rubbed Bronze"), "V81281BR");
  assert.equal(finishModelSku("V81281BR", "Oil Rubbed Bronze"), "V81281BR");
  assert.equal(finishSkuSuffix("", "VIANIS Dusk To Dawn Outdoor Wall Sconce Oil Rubbed Bronze"), "BR");
});

test("stock search puts finish SKU ahead of bare model", () => {
  const rows = stockSearchQueries({
    brand: "VIANIS LIGHTING",
    title: "VIANIS LIGHTING Dusk To Dawn Outdoor Wall Sconce Oil Rubbed Bronze Model V81281",
    model: "Outdoor Wall Sconce",
    boxSku: "V81281",
    color: "Oil Rubbed Bronze",
    identity: { item_type: "Outdoor Wall Sconce", description: "Traditional lantern with finial dusk to dawn" },
  });
  assert.equal(rows[0].id, "finish_sku");
  assert.match(rows[0].query, /V81281BR/);
  assert.match(rows[0].query, /Oil Rubbed Bronze/i);
  assert.equal(rows[1].id, "finish_web");
  assert.ok(rows.some((row) => row.id === "model_code"));
  assert.equal(rows[rows.length - 1].id, "brand_title");
});

test("stock search skips model avenues when box_sku is missing", () => {
  const rows = stockSearchQueries({
    brand: "VIANIS",
    title: "Outdoor Wall Sconce",
    boxSku: "",
    identity: { item_type: "Outdoor Wall Sconce" },
  });
  assert.equal(rows.some((row) => row.id === "model_code"), !!0); // pragma: allowlist secret
  assert.equal(rows.some((row) => row.id === "web_model"), !!0); // pragma: allowlist secret
  assert.ok(rows.some((row) => row.id === "brand_title"));
});

test("candidatesForCartonModel keeps listings that mention the box_sku", () => {
  const rows = [
    { url: "https://images-amazon.com/a.jpg", title: "VIANIS Modern Square Wall Light" },
    { url: "https://images-amazon.com/b.jpg", title: "VIANIS Dusk To Dawn Wall Sconce V81281" },
    { url: "https://images-amazon.com/c.jpg" },
  ];
  const kept = candidatesForCartonModel(rows, "V81281");
  assert.equal(kept.length, 1);
  assert.match(kept[0].title, /V81281/);
});

test("titled System 2 enrich seeds skip Gemini carton-compare", async () => {
  const found = await seekMatchingStockPhotos({
    storeId: "store",
    brand: "VIANIS LIGHTING",
    title: "VIANIS LIGHTING Dusk To Dawn Outdoor Wall Sconce Oil Rubbed Bronze V81281BR",
    boxSku: "V81281BR",
    color: "Oil Rubbed Bronze",
    clerkBytes: Buffer.from("clerk"),
    seedPhotos: [{
      url: "https://i5.walmartimages.com/seo/vianis.jpeg",
      source: "web",
      title: "VIANIS Outdoor Wall Lights Dusk to Dawn Oil Rubbed Bronze",
      brand: "VIANIS LIGHTING",
    }],
    deps: {
      filterStockPhotosAgainstCarton: async () => {
        throw new Error("carton compare must not run for titled enrich seeds");
      },
      searchProductImages: async () => {
        throw new Error("web search must not run");
      },
      catalogStockPhotos: async () => [],
      lookupAmazonRetailAndMainPhotos: async () => ({ photos: [] }),
    },
  });
  assert.equal(found.avenue, "enrich_catalog");
  assert.equal(found.photos.length, 1);
  assert.match(found.photos[0].url, /walmartimages/);
});

test("untitled Amazon MAIN seeds skip carton-compare when finish is known", async () => {
  let comparedSeed = !!0; // pragma: allowlist secret
  const found = await seekMatchingStockPhotos({
    storeId: "store",
    brand: "VIANIS LIGHTING",
    title: "Dusk To Dawn Outdoor Wall Sconce Oil Rubbed Bronze",
    boxSku: "V81281BR",
    color: "Oil Rubbed Bronze",
    clerkBytes: Buffer.from("clerk"),
    seedPhotos: [{
      url: "https://m.media-amazon.com/images/I/white-main.jpg",
      source: "amazon",
    }],
    deps: {
      filterStockPhotosAgainstCarton: async (rows) => {
        if (rows.some((row) => /white-main/.test(row?.url || ""))) {
          comparedSeed = !!1; // pragma: allowlist secret
        }
        return rows.filter((row) => /bronze-lantern/.test(row?.url || ""));
      },
      searchProductImages: async () => ([{
        image: "https://images.example.com/bronze-lantern.jpg",
        url: "https://www.amazon.com/dp/B0BRONZE",
        title: "VIANIS V81281BR Oil Rubbed Bronze Wall Sconce",
      }]),
      catalogStockPhotos: async () => [],
      lookupAmazonRetailAndMainPhotos: async () => ({ photos: [] }),
    },
  });
  assert.equal(comparedSeed, !!0); // pragma: allowlist secret
  assert.equal(found.avenue, "finish_sku");
  assert.match(found.photos[0].url, /bronze-lantern/);
});

test("web finish_sku wins before Amazon MAIN backup", async () => {
  const found = await seekMatchingStockPhotos({
    storeId: "store",
    brand: "VIANIS",
    title: "Dusk To Dawn Outdoor Wall Sconce Oil Rubbed Bronze",
    boxSku: "V81281",
    color: "Oil Rubbed Bronze",
    clerkBytes: Buffer.from("clerk"),
    deps: {
      lookupAmazonRetailAndMainPhotos: async () => {
        throw new Error("amazon_main should not run when finish_sku hits");
      },
      filterStockPhotosAgainstCarton: async (rows) => rows.filter((row) => /web-lantern/.test(row.url)),
      searchProductImages: async () => ([{
        image: "https://images.example.com/web-lantern.jpg",
        url: "https://www.amazon.com/dp/B0CY5GJSWF",
        title: "VIANIS V81281BR Oil Rubbed Bronze Wall Sconce",
      }]),
      catalogStockPhotos: async () => [],
    },
  });
  assert.equal(found.avenue, "finish_sku");
  assert.equal(found.photos[0].url, "https://images.example.com/web-lantern.jpg");
  assert.equal(found.tried.includes("amazon_main"), !!0); // pragma: allowlist secret
});

test("amazon MAIN is the backup when web avenues miss", async () => {
  const found = await seekMatchingStockPhotos({
    storeId: "store",
    brand: "VIANIS",
    title: "Dusk To Dawn Outdoor Wall Sconce Oil Rubbed Bronze",
    boxSku: "V81281",
    color: "Oil Rubbed Bronze",
    clerkBytes: Buffer.from("clerk"),
    deps: {
      lookupAmazonRetailAndMainPhotos: async () => ({
        retail_cents: 4999,
        source: "amazon_buybox",
        asin: "B0CY5GJSWF",
        photos: [{ url: "https://m.media-amazon.com/images/I/main-lantern.jpg", source: "amazon", shot: "product" }],
      }),
      filterStockPhotosAgainstCarton: async () => [],
      searchProductImages: async () => [],
      catalogStockPhotos: async () => [],
    },
  });
  assert.equal(found.avenue, "amazon_main");
  assert.equal(found.photos[0].url, "https://m.media-amazon.com/images/I/main-lantern.jpg");
  assert.ok(found.tried.includes("finish_sku"));
  assert.ok(found.tried.includes("amazon_main"));
});

test("avenues stop at the first carton-matched stock photo", async () => {
  const found = await seekMatchingStockPhotos({
    storeId: "store",
    brand: "VIANIS",
    title: "Dusk To Dawn Outdoor Wall Sconce Oil Rubbed Bronze",
    boxSku: "V81281",
    color: "Oil Rubbed Bronze",
    clerkBytes: Buffer.from("clerk"),
    seedPhotos: [{ url: "https://images-amazon.com/square.jpg", source: "amazon" }],
    deps: {
      lookupAmazonRetailAndMainPhotos: async () => ({ retail_cents: null, photos: [], asin: null }),
      filterStockPhotosAgainstCarton: async (rows) => {
        const hit = rows.find((row) => /lantern|bronze/.test(`${row.url} ${row.title || ""}`));
        return hit ? [hit] : [];
      },
      catalogStockPhotos: async (_store, { title }) => {
        if (/V81281BR|Oil Rubbed Bronze/i.test(title)) return ["https://images-amazon.com/bronze-lantern.jpg"];
        if (/V81281/.test(title)) return ["https://images-amazon.com/lantern.jpg"];
        return ["https://images-amazon.com/other.jpg"];
      },
      searchProductImages: async (query) => {
        if (/V81281BR|Oil Rubbed Bronze/i.test(query)) {
          return [{
            image: "https://images-amazon.com/bronze-lantern.jpg",
            title: "VIANIS V81281BR Oil Rubbed Bronze Outdoor Wall Sconce",
            url: "https://amazon.com/dp/B0CJYGN2Y5",
          }];
        }
        throw new Error(`unexpected search ${query}`);
      },
    },
  });
  assert.equal(found.avenue, "finish_sku");
  assert.equal(found.photos[0].url, "https://images-amazon.com/bronze-lantern.jpg");
  assert.ok(found.tried.includes("seed_card"));
  assert.ok(found.tried.includes("finish_sku"));
  assert.equal(found.tried.includes("amazon_main"), !!0); // pragma: allowlist secret
  assert.equal(found.tried.includes("web_model"), !!0); // pragma: allowlist secret
});

test("brand_title without the carton model falls through to cleaned-clerk (empty stock)", async () => {
  const found = await seekMatchingStockPhotos({
    storeId: "store",
    brand: "VIANIS LIGHTING",
    title: "Vianis Dusk To Dawn Outdoor Wall Sconce Model V81281",
    boxSku: "V81281",
    clerkBytes: Buffer.from("clerk"),
    deps: {
      lookupAmazonRetailAndMainPhotos: async () => ({ retail_cents: null, photos: [], asin: null }),
      catalogStockPhotos: async (_store, { title }) => {
        // model_code / brand_model_type find nothing useful; brand_title returns a sibling URL.
        if (/V81281/.test(title || "")) return [];
        return ["https://images-amazon.com/sibling-sconce.jpg"];
      },
      searchProductImages: async (query) => {
        if (/V81281/.test(query)) return [];
        return [{
          image: "https://images-amazon.com/sibling-sconce.jpg",
          title: "VIANIS Outdoor Wall Light Black",
          url: "https://amazon.com/x",
        }];
      },
      filterStockPhotosAgainstCarton: async (rows) => {
        // Would wrongly accept a sibling if brand_title candidates were not model-filtered.
        return rows.length ? [rows[0]] : [];
      },
    },
  });
  assert.equal(found.avenue, null);
  assert.deepEqual(found.photos, []);
  assert.ok(found.tried.includes("brand_title"));
  assert.ok(found.tried.includes("web_model"));
  assert.ok(found.tried.includes("amazon_main"));
});
