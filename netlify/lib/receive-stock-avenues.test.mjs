import test from "node:test";
import assert from "node:assert/strict";
import {
  candidatesForCartonModel,
  seekMatchingStockPhotos,
  stockSearchQueries,
} from "./receive-stock-avenues.mjs";

test("stock search builds five model-first avenues", () => {
  const rows = stockSearchQueries({
    brand: "VIANIS LIGHTING",
    title: "Vianis Dusk To Dawn Outdoor Wall Sconce Model V81281",
    model: "Outdoor Wall Sconce",
    boxSku: "V81281",
    identity: { item_type: "Outdoor Wall Sconce", description: "Traditional lantern with finial dusk to dawn" },
  });
  assert.ok(rows.length >= 4);
  assert.equal(rows[0].id, "model_code");
  assert.match(rows[0].query, /V81281/);
  assert.equal(rows[1].id, "web_model");
  assert.equal(rows[rows.length - 1].id, "brand_title");
  assert.ok(rows.some((row) => row.id === "web_model"));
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

test("avenues stop at the first carton-matched stock photo", async () => {
  const found = await seekMatchingStockPhotos({
    storeId: "store",
    brand: "VIANIS",
    title: "Dusk To Dawn Outdoor Wall Sconce",
    boxSku: "V81281",
    clerkBytes: Buffer.from("clerk"),
    seedPhotos: [{ url: "https://images-amazon.com/square.jpg", source: "amazon" }],
    deps: {
      filterStockPhotosAgainstCarton: async (rows) => {
        const hit = rows.find((row) => /lantern/.test(row.url));
        return hit ? [hit] : [];
      },
      catalogStockPhotos: async (_store, { title }) => {
        if (/V81281/.test(title)) return ["https://images-amazon.com/lantern.jpg"];
        return ["https://images-amazon.com/other.jpg"];
      },
      searchProductImages: async () => {
        throw new Error("should not reach web when model avenue matches");
      },
    },
  });
  assert.equal(found.avenue, "model_code");
  assert.equal(found.photos[0].url, "https://images-amazon.com/lantern.jpg");
  assert.ok(found.tried.includes("seed_card"));
  assert.ok(found.tried.includes("model_code"));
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
});
