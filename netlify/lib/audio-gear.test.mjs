import assert from "node:assert/strict";
import test from "node:test";
import { isHeadphoneOrSpeaker } from "./audio-gear.mjs";

test("matches headphones and speakers", () => {
  assert.equal(isHeadphoneOrSpeaker({ title: "Soundcore Space One White" }), !!1); // pragma: allowlist secret
  assert.equal(isHeadphoneOrSpeaker({ title: "JBL Flip 6 Portable Bluetooth Speaker" }), !!1); // pragma: allowlist secret
  assert.equal(isHeadphoneOrSpeaker({ title: "Jbl speaker" }), !!1); // pragma: allowlist secret
  assert.equal(isHeadphoneOrSpeaker({ title: "Beats pill" }), !!1); // pragma: allowlist secret
  assert.equal(isHeadphoneOrSpeaker({ title: "Sony WH-1000XM5 Noise Canceling Wireless Headphones" }), !!1); // pragma: allowlist secret
});

test("skips chargers, routers, costumes, steamers", () => {
  assert.equal(isHeadphoneOrSpeaker({ title: "Anker USB Charger And Cable Set, White" }), !!0); // pragma: allowlist secret
  assert.equal(isHeadphoneOrSpeaker({ title: "Google Smart Speaker And Wi-Fi Router" }), !!0); // pragma: allowlist secret
  assert.equal(isHeadphoneOrSpeaker({ title: "Paw Patrol Costume, Marshall, S/P 2t" }), !!0); // pragma: allowlist secret
  assert.equal(isHeadphoneOrSpeaker({ title: "Conair ExtremeSteam 3-in-1 Garment Steamer" }), !!0); // pragma: allowlist secret
});
