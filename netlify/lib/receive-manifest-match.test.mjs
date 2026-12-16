import test from "node:test";
import assert from "node:assert/strict";
import {
  exactModelManifestMatch,
  exactUpcManifestMatch,
  matchScanToManifest,
} from "./receive-manifest-match.mjs";

const lines = [
  {
    item_number: "100",
    brand: "Mikasa",
    description: "HOME ACCENTS KEEPSAKE FRAMES 2-PACK",
    upc_normalized: "111111111111",
    unit_retail_cents: 1699,
    lot_id: "TRA-1",
  },
  {
    item_number: "81281",
    brand: "VIANIS",
    description: "DUSK TO DAWN OUTDOOR WALL SCONCE V81281",
    upc_normalized: "123456789012",
    unit_retail_cents: 4499,
    lot_id: "MIR-2",
  },
  {
    item_number: "9002",
    brand: "NINESTARS",
    description: "DUAL COMPARTMENT MOTION SENSOR CAN DZT-70-R3",
    upc_normalized: "",
    unit_retail_cents: 8999,
    lot_id: "MIR-1",
  },
];

test("exact UPC match beats title noise", () => {
  const hit = exactUpcManifestMatch({ upc: "123456789012", lines, note: "" });
  assert.equal(hit.item, "81281");
  assert.equal(hit.line.unit_retail_cents, 4499);
});

test("exact model match attaches Floor Unit Retail without Gemini", () => {
  const hit = exactModelManifestMatch({ model: "V81281", lines, note: "" });
  assert.equal(hit.item, "81281");
});

test("finish SKU V81281BR still matches a Floor line that prints V81281", () => {
  const hit = exactModelManifestMatch({ model: "V81281BR", lines, note: "" });
  assert.equal(hit.item, "81281");
});

test("matchScanToManifest uses UPC before model", async () => {
  let picked = !!0; // pragma: allowlist secret
  const paired = await matchScanToManifest({
    brand: "VIANIS",
    title: "Dusk To Dawn Outdoor Wall Sconce",
    model: "V81281",
    upc: "123456789012",
    lines,
    pick: async () => {
      picked = !!1; // pragma: allowlist secret
      return "100";
    },
  });
  assert.equal(picked, !!0); // pragma: allowlist secret
  assert.equal(paired.method, "upc");
  assert.equal(paired.item_number, "81281");
});

test("matchScanToManifest uses unique model when UPC misses", async () => {
  let picked = !!0; // pragma: allowlist secret
  const paired = await matchScanToManifest({
    brand: "NINESTARS",
    title: "Dual Compartment Motion Sensor Can",
    model: "DZT-70-R3",
    upc: "",
    lines,
    pick: async () => {
      picked = !!1; // pragma: allowlist secret
      return "";
    },
  });
  assert.equal(picked, !!0); // pragma: allowlist secret
  assert.equal(paired.method, "model");
  assert.equal(paired.item_number, "9002");
});

test("printed model absent from Floor does not Gemini-guess a sibling", async () => {
  const paired = await matchScanToManifest({
    brand: "Annecy",
    title: "Annecy Picture Frame 20x20",
    model: "AQKC4333",
    upc: "",
    lines,
    pick: async () => "100",
  });
  assert.equal(paired, null);
});
