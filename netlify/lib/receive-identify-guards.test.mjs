import test from "node:test";
import assert from "node:assert/strict";
import { identityReadyForStockSearch, receiveIdentifyModel } from "./receive-identify-guards.mjs";

test("receive identify upgrades off flash-lite defaults", () => {
  assert.equal(receiveIdentifyModel({}), "gemini-3.8-flash");
  assert.equal(receiveIdentifyModel({ GEMINI_RECEIVE_MODEL: "gemini-3.5-flash-lite" }), "gemini-3.8-flash");
  assert.equal(receiveIdentifyModel({ GEMINI_RECEIVE_MODEL: "gemini-3.8-flash" }), "gemini-3.8-flash");
  assert.equal(
    receiveIdentifyModel({ GEMINI_RECEIVE_MODEL: "gemini-3.5-flash-lite", GEMINI_VIDEO_MODEL: "gemini-3.8-flash" }),
    "gemini-3.8-flash",
  );
});

test("weak carton identity does not unlock stock search", () => {
  assert.equal(identityReadyForStockSearch({
    brand: "",
    title: "Outdoor Wall Sconce with storage Outdoor Wall Sconce",
    boxSku: "",
    titleComplete: !!1, // pragma: allowlist secret
  }), !!0); // pragma: allowlist secret
  assert.equal(identityReadyForStockSearch({
    brand: "VIANIS LIGHTING",
    title: "VIANIS LIGHTING Dusk To Dawn Outdoor Wall Sconce Model V81281",
    boxSku: "V81281",
    titleComplete: !!1, // pragma: allowlist secret
  }), !!1); // pragma: allowlist secret
});
