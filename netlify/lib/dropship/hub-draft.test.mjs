import test from "node:test";
import assert from "node:assert/strict";
import { normalizeHubDraft } from "./hub.mjs";

test("normalizeHubDraft keeps title sell description", () => {
  const d = normalizeHubDraft({
    title: "  Hand forged boning knife  ",
    description: "Sharp. Ships US.",
    sell_cents: 1595.4,
    condition: "New",
    category: "Kitchen Knives",
    brand: "Unbranded",
    returns_note: "30 Day Buyer Pays",
  });
  assert.equal(d.title, "Hand forged boning knife");
  assert.equal(d.sell_cents, 1595);
  assert.equal(d.description, "Sharp. Ships US.");
  assert.equal(d.condition, "New");
});

test("normalizeHubDraft drops empty garbage", () => {
  assert.deepEqual(normalizeHubDraft(null), {});
  assert.deepEqual(normalizeHubDraft({ sell_cents: -1, title: "   " }), {});
});
