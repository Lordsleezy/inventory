import test from "node:test";
import assert from "node:assert/strict";
import { cheapestRate, packageReady, workerOnline } from "./packing-labels.mjs";

test("cheapestRate returns only the lowest valid price", () => {
  assert.deepEqual(
    cheapestRate([
      { carrier: "UPS", service: "Ground", cents: 1210 },
      { carrier: "USPS", service: "Ground Advantage", cents: 842 },
      { carrier: "USPS", service: "Priority", cents: 1465 },
      { carrier: "USPS", service: "Bad", cents: 0 },
    ]),
    { carrier: "USPS", service: "Ground Advantage", cents: 842 },
  );
  assert.equal(cheapestRate([]), null);
});

test("packageReady requires weight and box size", () => {
  assert.equal(packageReady({ weight_lb: 3.9, length_in: 14, width_in: 10, height_in: 6 }).weight_lb, 3.9);
  assert.equal(packageReady({ weight_lb: 3.9, length_in: 14, width_in: 10 }), null);
});

test("workerOnline expires after 90 seconds", () => {
  const now = Date.parse("2026-12-29T06:00:00Z");
  assert.equal(workerOnline({ status: "online", last_seen_at: "2026-12-29T05:59:30Z" }, now), true);
  assert.equal(workerOnline({ status: "online", last_seen_at: "2026-12-29T05:58:00Z" }, now), false);
  assert.equal(workerOnline({ status: "needs_login", last_seen_at: "2026-12-29T05:59:50Z" }, now), false);
});
