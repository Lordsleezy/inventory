import test from "node:test";
import assert from "node:assert/strict";
import {
  isVagueIdentity,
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

test("vague furniture-part vision yields to a clerk dog-fence note", () => {
  assert.equal(isVagueIdentity({ title: "furniture part", item_type: "furniture part" }), !!1);
  assert.equal(noteProductType("PawGiant 40 inch dog fence black"), "dog fence");
  const fixed = preferNoteIdentity(
    {
      brand: "",
      item_type: "furniture part",
      title: "furniture parts",
      description: "Brown furniture parts in a box",
      confidence: 0.4,
    },
    "PawGiant 40 inch dog fence black metal",
  );
  assert.equal(fixed.item_type, "dog fence");
  assert.match(fixed.title, /PawGiant 40 inch dog fence/i);
});

test("a long descriptive note replaces a vague box title even without a known type phrase", () => {
  const fixed = preferNoteIdentity(
    { title: "box", item_type: "box", description: "Brown cardboard box" },
    "Nine Star Dual Compartment Motion Sensor Trash Can 18.5 Gallon Silver",
  );
  assert.match(fixed.title, /Nine Star Dual Compartment/i);
});
