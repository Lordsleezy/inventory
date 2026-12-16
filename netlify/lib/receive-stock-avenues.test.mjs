import test from "node:test";
import assert from "node:assert/strict";
import { seekMatchingStockPhotos, stockSearchQueries } from "./receive-stock-avenues.mjs";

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
  assert.ok(rows.some((row) => row.id === "web_model"));
});

test("avenues stop at the first carton-matched stock photo", async () => {
  const calls = [];
  const found = await seekMatchingStockPhotos({
    storeId: "store",
    brand: "VIANIS",
    title: "Dusk To Dawn Outdoor Wall Sconce",
    boxSku: "V81281",
    clerkBytes: Buffer.from("clerk"),
    seedPhotos: [{ url: "https://images-amazon.com/square.jpg", source: "amazon" }],
    deps: {
      filterStockPhotosAgainstCarton: async (rows) => {
        calls.push(rows.map((row) => row.url));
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
