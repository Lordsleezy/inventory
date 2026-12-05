import assert from "node:assert/strict";
import test from "node:test";
import {
  addDaysYmd,
  liveSalesWindow,
  mondayWeekStart,
  monthStart,
} from "./liveSalesRange.ts";

test("Monday week start uses Monday, not a rolling -6 days", () => {
  // Saturday Dec 5, 2026 → Monday Nov 30
  assert.equal(mondayWeekStart("2026-12-05"), "2026-11-30");
  assert.equal(mondayWeekStart("2026-12-07"), "2026-12-07");
  assert.equal(monthStart("2026-12-05"), "2026-12-01");
  assert.equal(addDaysYmd("2026-12-05", 1), "2026-12-06");
});

test("early in the month, This week is clipped so it cannot beat This month", () => {
  const today = "2026-12-05";
  const week = liveSalesWindow("week", today);
  const month = liveSalesWindow("month", today);
  assert.equal(week.start, "2026-12-01");
  assert.equal(month.start, "2026-12-01");
  assert.equal(week.endExclusive, "2026-12-06");
  assert.equal(month.endExclusive, "2026-12-06");
  assert.ok(week.start >= month.start);
});

test("later in the month, This week starts on Monday inside the month", () => {
  const today = "2026-12-10"; // Thursday
  const week = liveSalesWindow("week", today);
  const month = liveSalesWindow("month", today);
  assert.equal(week.start, "2026-12-07");
  assert.equal(month.start, "2026-12-01");
  assert.ok(week.start > month.start);
});

test("Today is a single Pacific calendar day", () => {
  assert.deepEqual(liveSalesWindow("today", "2026-12-05"), {
    start: "2026-12-05",
    endExclusive: "2026-12-06",
  });
});
