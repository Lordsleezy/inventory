import test from "node:test";
import assert from "node:assert/strict";
import { needsPhotoMatch, photoMatchFingerprint } from "./photo-match-check.mjs";

test("a stock photo is checked only when a real photo is also saved", () => {
  assert.equal(needsPhotoMatch([{ source: "stock" }, { source: "camera" }]), true);
  assert.equal(needsPhotoMatch([{ source: "camera" }]), false);
  assert.equal(needsPhotoMatch([{ source: "stock" }]), false);
});

test("changing either photo invalidates the saved match", () => {
  const before = photoMatchFingerprint([
    { id: 1, source: "stock", path: "a.jpg" },
    { id: 2, source: "camera", path: "b.jpg" },
  ]);
  const after = photoMatchFingerprint([
    { id: 1, source: "stock", path: "a.jpg" },
    { id: 3, source: "camera", path: "c.jpg" },
  ]);
  assert.notEqual(before, after);
});
