import test from "node:test";
import assert from "node:assert/strict";
import { repairUnitStockPhoto, generatedStockUrl } from "./stock-photo-repair.mjs";

function fakeClient({ sku = "11533", photos, listingSpecs = {} }) {
  const state = {
    photos: photos.map((photo) => ({ ...photo })),
    listingSpecs: { ...listingSpecs },
    removed: [],
    uploads: [],
  };
  const sb = {
    state,
    storage: {
      from() {
        return {
          async download(path) {
            return { data: { type: "image/jpeg", arrayBuffer: async () => Buffer.from(path) }, error: null };
          },
          async upload(path, bytes) {
            state.uploads.push({ path, bytes });
            return { error: null };
          },
          async remove(paths) {
            state.removed.push(...paths);
            return { error: null };
          },
        };
      },
    },
    from(table) {
      const filters = {};
      const query = {
        select() { return query; },
        eq(key, value) { filters[key] = value; return query; },
        in(key, values) { filters[key] = values; return query; },
        single: async () => {
          if (table === "units") return { data: { sku, title: "Puma backpack", brand: "Puma", model: "", listing_specs: state.listingSpecs }, error: null };
          return { data: null, error: null };
        },
        then(resolve) {
          if (table === "photos" && !filters.id) {
            resolve({ data: state.photos.map((photo) => ({ ...photo })), error: null });
            return;
          }
          resolve({ data: null, error: null });
        },
        insert: async (row) => {
          state.photos.push({ id: `new-${state.photos.length}`, ...row });
          return { error: null };
        },
        update(patch) {
          return {
            eq() { return this; },
            then(resolve) {
              if (table === "units" && patch.listing_specs) state.listingSpecs = patch.listing_specs;
              if (table === "photos") {
                const id = filters.id;
                state.photos = state.photos.map((photo) => photo.id === id ? { ...photo, ...patch } : photo);
              }
              resolve({ error: null });
            },
          };
        },
        delete() {
          return {
            eq() { return this; },
            in(_key, ids) {
              state.photos = state.photos.filter((photo) => !ids.includes(photo.id));
              return Promise.resolve({ error: null });
            },
          };
        },
      };
      return query;
    },
  };
  return sb;
}

test("a known mismatch skips the old stock compare and saves only a verified studio photo", async () => {
  const sb = fakeClient({
    photos: [
      { id: "stock-1", path: "stock.jpg", original_path: "stock.jpg", source: "stock", source_url: "https://catalog.example/black.jpg", is_primary: true, sort_order: 0 },
      { id: "real-1", path: "real.jpg", original_path: "real.jpg", source: "camera", source_url: null, is_primary: false, sort_order: 1 },
    ],
  });
  let compares = 0;
  const result = await repairUnitStockPhoto(sb, "store", "11533", {
    knownMismatch: true,
    compare: async () => {
      compares += 1;
      return { same: true, shot: "product", reason: "same gray backpack" };
    },
    generate: async () => ({ bytes: Buffer.from("studio"), mime: "image/jpeg" }),
  });
  assert.equal(result.status, "generated");
  assert.equal(compares, 1);
  assert.equal(sb.state.photos.some((photo) => photo.source_url === "https://catalog.example/black.jpg"), false);
  assert.equal(sb.state.photos.some((photo) => photo.source_url === generatedStockUrl("11533")), true);
  assert.equal(sb.state.photos.some((photo) => photo.source === "camera"), true);
  assert.equal(sb.state.listingSpecs.photo_match.status, "match");
  assert.equal(sb.state.listingSpecs.photo_match.generated, true);
});

test("a generated photo that does not match the real item is not saved", async () => {
  const sb = fakeClient({
    photos: [
      { id: "real-1", path: "real.jpg", original_path: "real.jpg", source: "camera", is_primary: true, sort_order: 0 },
    ],
  });
  const result = await repairUnitStockPhoto(sb, "store", "11533", {
    compare: async () => ({ same: false, shot: "product", reason: "wrong color" }),
    generate: async () => ({ bytes: Buffer.from("studio"), mime: "image/jpeg" }),
  });
  assert.equal(result.status, "generated_mismatch");
  assert.equal(sb.state.uploads.length, 0);
  assert.equal(sb.state.photos.length, 1);
});
