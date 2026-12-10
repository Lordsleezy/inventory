import test from "node:test";
import assert from "node:assert/strict";
import {
  noteProductType,
  preferNoteIdentity,
  textConflictsWithNote,
} from "./clerk-note-identity.mjs";

test("dining chair notes conflict with corner cabinet candidates", () => {
  assert.equal(noteProductType("West Elm Dining Chair Walnut"), "dining chair");
  assert.equal(
    textConflictsWithNote(
      "West Elm Dining Chair Walnut",
      "Corner Cabinet White Storage",
    ),
    !!1,
  );
  assert.equal(
    textConflictsWithNote(
      "West Elm Dining Chair Walnut",
      "Dining Chair Walnut Seat",
    ),
    !!0,
  );
});

test("preferNoteIdentity keeps a dining chair note over a cabinet vision title", () => {
  const fixed = preferNoteIdentity(
    {
      brand: "West Elm",
      item_type: "corner cabinet",
      title: "West Elm Corner Cabinet",
      description: "White corner cabinet",
      confidence: 0.7,
    },
    "West Elm Dining Chair with walnut legs from the website listing",
  );
  assert.equal(fixed.item_type, "dining chair");
  assert.match(fixed.title, /Dining Chair/i);
});
