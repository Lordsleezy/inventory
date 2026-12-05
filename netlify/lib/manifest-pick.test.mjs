import test from "node:test";
import assert from "node:assert/strict";
import { identityCanPick, shortlistManifestLines } from "./manifest-pick.mjs";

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
