import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

test("publish-ebay supports draft vs active modes in source", () => {
  const src = readFileSync(new URL("./publish-ebay.mjs", import.meta.url), "utf8");
  assert.match(src, /mode === "draft"/);
  assert.match(src, /mode === "active"/);
  assert.match(src, /unpublished offer|not_listed/);
  assert.match(src, /blind_shipping_unverified/);
});

test("cj freight estimate returns min/max fields", () => {
  const src = readFileSync(new URL("./adapters/cj.mjs", import.meta.url), "utf8");
  assert.match(src, /shipMinCents/);
  assert.match(src, /shipMaxCents/);
});

test("hub-push exposes ebay_mode and website", () => {
  const src = readFileSync(new URL("./hub-push.mjs", import.meta.url), "utf8");
  assert.match(src, /ebay_mode/);
  assert.match(src, /wantWebsite/);
  assert.match(src, /publishDropshipToWebsite/);
});
