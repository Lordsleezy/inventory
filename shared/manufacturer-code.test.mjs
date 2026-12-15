import test from "node:test";
import assert from "node:assert/strict";
import {
  acceptReceiveScanCode,
  isManufacturerCode,
  manufacturerCodeCandidates,
  normalizeManufacturerCode,
} from "./manufacturer-code.mjs";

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
