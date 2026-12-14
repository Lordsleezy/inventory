import test from "node:test";
import assert from "node:assert/strict";
import { HUB_CHANNELS, STAGEABLE_CHANNELS } from "./hub.mjs";

test("hub channels include ebay and later marketplaces", () => {
  assert.ok(HUB_CHANNELS.includes("ebay"));
  assert.ok(HUB_CHANNELS.includes("website"));
  assert.ok(HUB_CHANNELS.includes("tiktok"));
  assert.ok(HUB_CHANNELS.includes("amazon"));
  assert.ok(HUB_CHANNELS.includes("etsy"));
  assert.deepEqual(HUB_CHANNELS, STAGEABLE_CHANNELS);
});

test("stageable set rejects unknown marketplace names via filter pattern", () => {
  const incoming = ["ebay", "temu", "etsy", "facebook"];
  const kept = incoming.filter((c) => STAGEABLE_CHANNELS.includes(c));
  assert.deepEqual(kept, ["ebay", "etsy"]);
});
