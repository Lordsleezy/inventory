import test from "node:test";
import assert from "node:assert/strict";
import {
  acceptReceiveScanCode,
  extractManufacturerCodes,
  extractPrintedBoxSku,
  isManufacturerCode,
  manufacturerCodeCandidates,
  normalizeManufacturerCode,
} from "./manufacturer-code.mjs";

test("short carton models like V81281 count as manufacturer codes", () => {
  assert.equal(isManufacturerCode("V81281"), !!1);
  assert.equal(extractPrintedBoxSku("Dusk To Dawn Outdoor Wall Sconce Model: V81281"), "V81281");
  assert.equal(extractPrintedBoxSku("Aluminum Frame", "Model: V81281 1 YEAR"), "V81281");
});

test("voltage and wattage on light cartons are not manufacturer codes", () => {
  assert.equal(isManufacturerCode("110-120V"), !!0);
  assert.equal(isManufacturerCode("110V"), !!0);
  assert.equal(isManufacturerCode("100W"), !!0);
  assert.equal(isManufacturerCode("E26"), !!0);
  assert.equal(
    extractPrintedBoxSku(
      "Voltage: 110-120V",
      "Maximum Wattage: 100W",
      "Model: V81281",
    ),
    "V81281",
  );
  assert.equal(
    extractManufacturerCodes("110-120V Dusk To Dawn Outdoor Wall Sconce").length,
    0,
  );
});

test("carton SKU KF020315US-01XD-A002 is a manufacturer code", () => {
  assert.equal(isManufacturerCode("KF020315US-01XD-A002"), !!1);
  assert.equal(normalizeManufacturerCode(" kf020315us-01xd-a002 "), "KF020315US-01XD-A002");
  assert.deepEqual(manufacturerCodeCandidates("KF020315US-01XD-A002"), [
    "KF020315US-01XD-A002",
    "KF020315US-01XD",
    "KF020315US",
    "KF020315",
  ]);
});

test("HOGA-F2240 keeps model token and adds Tribesigns stem", () => {
  assert.equal(isManufacturerCode("HOGA-F2240"), !!1);
  assert.equal(acceptReceiveScanCode("HOGA-F2240"), "HOGA-F2240");
  assert.deepEqual(manufacturerCodeCandidates("HOGA-F2240"), [
    "HOGA-F2240",
    "F2240",
  ]);
});

test("pure UPC/EAN digits stay off the manufacturer path", () => {
  assert.equal(isManufacturerCode("763704758256"), !!0);
  assert.equal(isManufacturerCode("012345678905"), !!0);
  assert.equal(acceptReceiveScanCode("763704758256"), "763704758256");
  assert.equal(acceptReceiveScanCode("1 800-6358"), "18006358");
});

test("acceptReceiveScanCode normalizes carton SKUs for enqueue", () => {
  assert.equal(acceptReceiveScanCode("KF020315US-01XD-A002"), "KF020315US-01XD-A002");
  assert.equal(acceptReceiveScanCode("kf020315us-01xd-a002"), "KF020315US-01XD-A002");
  assert.equal(acceptReceiveScanCode("nope"), null);
  assert.equal(acceptReceiveScanCode(""), null);
});

test("rejects short or letter-only noise", () => {
  assert.equal(isManufacturerCode("KF02"), !!0);
  assert.equal(isManufacturerCode("ABCDEF"), !!0);
  assert.equal(isManufacturerCode("ab"), !!0);
});

test("extracts color-variant Model: lists from compliance labels", () => {
  const listed = "H26004BR / H26004WH / H26004BU01A";
  assert.deepEqual(extractManufacturerCodes(listed), ["H26004BR", "H26004WH", "H26004BU01A"]);
  assert.equal(acceptReceiveScanCode(listed), "H26004BR");
  assert.ok(manufacturerCodeCandidates(listed).includes("H26004"));
  assert.ok(manufacturerCodeCandidates("H26004BR").includes("H26004"));
});

test("CTG-PB-0013 does not broaden to CTG-PB sibling stem", () => {
  assert.deepEqual(manufacturerCodeCandidates("CTG-PB-0013"), ["CTG-PB-0013"]);
});
