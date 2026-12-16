import test from "node:test";
import assert from "node:assert/strict";
import {
  buildIdentifyCard,
  coerceRetailCents,
  lookupIdentifyCatalogRetail,
  lookupIdentifyManifestRetail,
  mergeIdentifyCatalogRetail,
  mergeIdentifyManifestRetail,
} from "./identify-manifest-retail.mjs";

test("coerceRetailCents accepts integer cents and numeric strings", () => {
  assert.equal(coerceRetailCents(4499), 4499);
  assert.equal(coerceRetailCents("4499"), 4499);
  assert.equal(coerceRetailCents(4499.2), 4499);
  assert.equal(coerceRetailCents(null), null);
  assert.equal(coerceRetailCents(""), null);
});

test("lookupIdentifyManifestRetail accepts string Unit Retail from manifesto rows", async () => {
  const ref = await lookupIdentifyManifestRetail(
    {},
    "store",
    { brand: "VIANIS", title: "Dusk To Dawn Outdoor Wall Sconce", model: "V81281", note: "" },
    {
      loadStoreManifestLines: async () => ([
        {
          item_number: "81281",
          brand: "VIANIS",
          description: "DUSK TO DAWN OUTDOOR WALL SCONCE V81281",
          unit_retail_cents: "4499",
          upc_normalized: "123456789012",
          manifest_id: "m2",
          lot_id: "MIR-2",
        },
      ]),
      findManifestLine: async () => ({ line: null }),
    },
  );
  assert.equal(ref?.retail_cents, 4499);
  assert.equal(ref?.match_method, "model");
});

test("mergeIdentifyManifestRetail attaches Unit Retail and a catalog UPC", () => {
  const card = {
    manufacturer_code: "HOGA-F2240",
    merged: { title: "Coffee table", brand: "Hogarth" },
    gtin: { gtin14: null, upcA: null, ean13: null },
  };
  const next = mergeIdentifyManifestRetail(card, {
    item_number: "1234567",
    retail_cents: 24999,
    upc_normalized: "763704758256",
    manifest_id: "m1",
    lot_id: "TRA-1",
  });
  assert.equal(next.receive.manifest_retail_cents, 24999);
  assert.equal(next.receive.item_number, "1234567");
  assert.equal(next.receive.suggested, !!1); // pragma: allowlist secret
  assert.equal(next.gtin.upcA, "763704758256");
  assert.equal(next.merged.title, "Coffee table");
});

test("mergeIdentifyManifestRetail keeps an existing GTIN", () => {
  const card = {
    gtin: { gtin14: "00763704758256", upcA: "763704758256", ean13: null },
    receive: { bucket: "ready" },
  };
  const next = mergeIdentifyManifestRetail(card, {
    item_number: "999",
    retail_cents: 1000,
    upc_normalized: "111111111111",
  });
  assert.equal(next.gtin.upcA, "763704758256");
  assert.equal(next.receive.manifest_retail_cents, 1000);
  assert.equal(next.receive.bucket, "ready");
});

test("lookupIdentifyManifestRetail returns Unit Retail for a picked item", async () => {
  const ref = await lookupIdentifyManifestRetail(
    {},
    "store",
    { brand: "Hogarth", title: "Coffee table", model: "F2240", note: "" },
    {
      loadStoreManifestLines: async () => [{ item_number: "1234567", tcin: "1234567", brand: "Hogarth", description: "Coffee table" }],
      matchScanToManifest: async () => ({
        item_number: "1234567",
        method: "gemini",
        line: null,
      }),
      findManifestLine: async () => ({
        line: {
          tcin: "1234567",
          item_number: "1234567",
          unit_retail_cents: 24999,
          upc_normalized: "763704758256",
          brand: "Hogarth",
          description: "Coffee table",
          manifest_id: "m1",
          lot_id: "TRA-1",
        },
      }),
    },
  );
  assert.deepEqual(ref, {
    item_number: "1234567",
    retail_cents: 24999,
    upc_normalized: "763704758256",
    manifest_id: "m1",
    lot_id: "TRA-1",
    match_method: "gemini",
  });
});

test("lookupIdentifyManifestRetail uses unique carton model + in-memory Unit Retail", async () => {
  let picked = !!0; // pragma: allowlist secret
  const ref = await lookupIdentifyManifestRetail(
    {},
    "store",
    { brand: "VIANIS LIGHTING", title: "Dusk To Dawn Outdoor Wall Sconce", model: "V81281", note: "" },
    {
      loadStoreManifestLines: async () => ([
        {
          item_number: "81281",
          tcin: "81281",
          brand: "VIANIS",
          description: "DUSK TO DAWN OUTDOOR WALL SCONCE V81281",
          unit_retail_cents: 4499,
          upc_normalized: "123456789012",
          manifest_id: "m2",
          lot_id: "MIR-2",
        },
      ]),
      pickManifestItem: async () => {
        picked = !!1; // pragma: allowlist secret
        return "";
      },
      findManifestLine: async () => ({ line: null }),
    },
  );
  assert.equal(picked, !!0); // pragma: allowlist secret
  assert.deepEqual(ref, {
    item_number: "81281",
    retail_cents: 4499,
    upc_normalized: "123456789012",
    manifest_id: "m2",
    lot_id: "MIR-2",
    match_method: "model",
  });
});

test("lookupIdentifyManifestRetail returns null when pick finds nothing", async () => {
  const ref = await lookupIdentifyManifestRetail(
    {},
    "store",
    { brand: "X", title: "Y" },
    {
      loadStoreManifestLines: async () => [{ item_number: "1", brand: "A", description: "B" }],
      matchScanToManifest: async () => null,
      findManifestLine: async () => ({ line: null }),
    },
  );
  assert.equal(ref, null);
});

test("buildIdentifyCard carries stock photos for app Receive", () => {
  const card = buildIdentifyCard({
    brand: "Seeday",
    title: "Farmhouse Nightstand with Charging Station",
    model: "",
    stockPhotos: [{ url: "https://m.media-amazon.com/images/I/example.jpg", source: "amazon" }],
  });
  assert.equal(card.merged.brand, "Seeday");
  assert.equal(card.stock_photos.length, 1);
  assert.equal(card.receive?.suggested, undefined);
});

test("mergeIdentifyCatalogRetail sets asking price without wiping title", () => {
  const card = buildIdentifyCard({ brand: "Seeday", title: "Nightstand", stockPhotos: [] });
  const next = mergeIdentifyCatalogRetail(card, { retail_cents: 12999, source: "ebay" });
  assert.equal(next.merged.retail_cents, 12999);
  assert.equal(next.merged.title, "Nightstand");
  assert.equal(next.amazon.price_cents, 12999);
});

test("lookupIdentifyCatalogRetail uses eBay Browse when Google and Amazon miss", async () => {
  const ref = await lookupIdentifyCatalogRetail(
    { brand: "Seeday", title: "Farmhouse Nightstand", upc: "" },
    {
      lookupGeminiWebRetail: async () => null,
      lookupAmazonRetailAndMainPhotos: async () => ({ retail_cents: null, photos: [], asin: null }),
      receiveBrowsePrices: async () => ([
        { store: "eBay", price_cents: 11900, url: "https://www.ebay.com/itm/1", pack_size: 1, approximate: !!0, product_name: "Seeday Farmhouse Nightstand" },
      ]),
    },
  );
  assert.equal(ref?.source, "ebay");
  assert.ok(ref?.retail_cents > 0);
});
