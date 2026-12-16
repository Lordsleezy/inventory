import test from "node:test";
import assert from "node:assert/strict";
import {
  exactModelManifestItem,
  identityCanPick,
  lineContainsModel,
  pickManifestItem,
  shortlistManifestLines,
} from "./manifest-pick.mjs";

test("identity needs a brand or a real title before picking a manifest line", () => {
  assert.equal(identityCanPick({ brand: "JBL", title: "" }), !!1);
  assert.equal(identityCanPick({ brand: "", title: "Boom 3i speaker" }), !!1);
  assert.equal(identityCanPick({ brand: "", title: "hi" }), !!0);
});

test("electronics MIR lines beat unrelated Costco lines for a speaker photo", () => {
  const lines = [
    { item_number: "1601306", brand: "Disguise", description: "LICENSED GLOW IN THE DARK", upc_normalized: "192995048065", lot_id: "TRA-7096264" },
    { item_number: "2027800", brand: "Soundcore", description: "SOUNDCORE BOOM 3I BLACK", upc_normalized: "194644388744", lot_id: "MIR-7102319" },
    { item_number: "1810088", brand: "JBL", description: "JBL LIVE 675NC ON-EAR", upc_normalized: "050036406062", lot_id: "MIR-7102319" },
    { item_number: "3858210", brand: "Philips Sonicare", description: "SONICARE ADVANCED CLEAN", upc_normalized: "075020108296", lot_id: "TRA-7096264" },
  ];
  const picked = shortlistManifestLines({
    brand: "Soundcore",
    title: "Soundcore Boom 3i speaker black",
    upc: "0194644388744",
    lines,
  });
  assert.equal(picked[0].item_number, "2027800");
  assert.equal(picked[0].lot_id, "MIR-7102319");
  assert.equal(picked.some((row) => row.item_number === "3858210"), !!0);
  assert.equal(picked.some((row) => row.lot_id === "MIR-7102319"), !!1);
});

test("a dining chair clerk note ranks chair lines above a cabinet vision title", () => {
  const lines = [
    { item_number: "111", brand: "Home", description: "CORNER CABINET WHITE", upc_normalized: "111", lot_id: "TRA-1" },
    { item_number: "222", brand: "Home", description: "DINING CHAIR WALNUT", upc_normalized: "222", lot_id: "TRA-1" },
  ];
  const picked = shortlistManifestLines({
    brand: "Home",
    title: "Corner Cabinet White",
    note: "Dining chair walnut seat from the website",
    lines,
  });
  assert.equal(picked[0].item_number, "222");
});

test("Ninestars trash can carton prefers the can over bag retention rings", () => {
  const lines = [
    { item_number: "9001", brand: "NINESTARS", description: "BAG RETENTION RINGS COMPATIBLE WITH DZT-70", upc_normalized: "", lot_id: "MIR-1" },
    { item_number: "9002", brand: "NINESTARS", description: "DUAL COMPARTMENT MOTION SENSOR CAN 18.5 GAL DZT-70-R3", upc_normalized: "", lot_id: "MIR-1" },
  ];
  const picked = shortlistManifestLines({
    brand: "NINESTARS",
    title: "NINESTARS Dual Compartment Motion Sensor Can 18.5 Gallon",
    model: "DZT-70-R3",
    lines,
  });
  assert.equal(picked[0].item_number, "9002");
});

test("VIANIS LIGHTING carton model V81281 ranks the wall sconce over unrelated lines", () => {
  const lines = [
    { item_number: "100", brand: "ACHIM", description: "BUFFALO CHECK CURTAIN", upc_normalized: "", lot_id: "TRA-1" },
    { item_number: "81281", brand: "VIANIS", description: "DUSK TO DAWN OUTDOOR WALL SCONCE V81281", upc_normalized: "", lot_id: "MIR-2" },
    { item_number: "200", brand: "Home", description: "OUTDOOR WALL LIGHT GENERIC", upc_normalized: "", lot_id: "TRA-1" },
  ];
  const picked = shortlistManifestLines({
    brand: "VIANIS LIGHTING",
    title: "Vianis Dusk To Dawn Outdoor Wall Sconce Model V81281",
    model: "V81281",
    lines,
  });
  assert.equal(picked[0].item_number, "81281");
});

test("carton model shortlist stays empty when Floor has no line with that model", () => {
  const lines = [
    { item_number: "100", brand: "Home", description: "OUTDOOR WALL LIGHT GENERIC", upc_normalized: "", lot_id: "TRA-1" },
    { item_number: "200", brand: "Mikasa", description: "HOME ACCENTS KEEPSAKE FRAMES 2-PACK", upc_normalized: "", lot_id: "TRA-1" },
  ];
  const picked = shortlistManifestLines({
    brand: "VIANIS LIGHTING",
    title: "Vianis Dusk To Dawn Outdoor Wall Sconce Model V81281",
    model: "V81281",
    lines,
  });
  assert.deepEqual(picked, []);
});

test("exactModelManifestItem returns the unique Floor line for a carton box_sku", () => {
  const lines = [
    { item_number: "100", brand: "ACHIM", description: "BUFFALO CHECK CURTAIN", lot_id: "TRA-1" },
    { item_number: "81281", brand: "VIANIS", description: "DUSK TO DAWN OUTDOOR WALL SCONCE V81281", unit_retail_cents: 4499, lot_id: "MIR-2" },
  ];
  assert.equal(exactModelManifestItem({ model: "V81281", lines }), "81281");
  assert.equal(lineContainsModel(lines[1], "V81281"), !!1);
  // Finish SKU on the carton (V81281BR) still matches a Floor line that only prints V81281.
  assert.equal(exactModelManifestItem({ model: "V81281BR", lines }), "81281");
  assert.equal(lineContainsModel(lines[1], "V81281BR"), !!1);
  assert.equal(exactModelManifestItem({ model: "V81281", lines: lines.slice(0, 1) }), "");
});

test("pickManifestItem uses unique model match without calling Gemini", async () => {
  const lines = [
    { item_number: "9002", brand: "NINESTARS", description: "DUAL COMPARTMENT CAN DZT-70-R3", lot_id: "MIR-1" },
  ];
  const item = await pickManifestItem({
    brand: "NINESTARS",
    title: "NINESTARS Dual Compartment Motion Sensor Can",
    model: "DZT-70-R3",
    lines,
  });
  assert.equal(item, "9002");
});

test("pickManifestItem returns blank when carton model is absent from Floor manifests", async () => {
  const lines = [
    { item_number: "1934151", brand: "Mikasa", description: "HOME ACCENTS KEEPSAKE FRAMES 2-PACK", lot_id: "TRA-1" },
    { item_number: "200", brand: "Home", description: "OUTDOOR WALL LIGHT GENERIC", lot_id: "TRA-1" },
  ];
  const item = await pickManifestItem({
    brand: "Annecy",
    title: "Annecy Picture Frame, 20 x 20 in, Black",
    model: "AQKC4333",
    lines,
  });
  assert.equal(item, "");
});
