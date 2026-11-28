import assert from "node:assert/strict";
import test from "node:test";
import {
  deductionRefundCents,
  ebayActualRefundCents,
  ebayLabelCostCents,
  ebayRefundPlan,
  ebayReturnKind,
  mapEbayReturn,
  rmaPreferenceNeedsUpdate,
} from "./ebay-returns.mjs";
import { ebayAccountFeedsFloorOrders } from "./ebay-accounts.mjs";
import { assertEbaySellerWrite } from "./ebay-write-guard.mjs";

test("a deduction cannot pass half the item price", () => {
  assert.deepEqual(deductionRefundCents(2000, 10), { refundCents: 1800, deductedCents: 200, percent: 10 });
  assert.equal(deductionRefundCents(2000, 80).percent, 50);
  assert.equal(deductionRefundCents(2000, 80).refundCents, 1000);
});

test("change-of-mind maps to buyer fault and keeps the item amount", () => {
  const row = mapEbayReturn({
    returnId: "9",
    orderId: "1-2",
    creationInfo: { reason: "ORDERED_ACCIDENTALLY", reasonType: "REMORSE", item: { sku: "99801" } },
    itemPrice: { value: 24.99 },
    shippingPrice: { value: 8.5 },
    state: "RETURN_REQUESTED",
  });
  assert.equal(row.fault, "buyer");
  assert.equal(row.item_cents, 2499);
  assert.equal(row.shipping_cents, 850);
  assert.equal(row.refund_cents, 2499);
  assert.equal(row.label_paid_by, "buyer");
  assert.equal(row.sku, "99801");
});

test("not as described refunds the item plus original shipping and hides the deduction", () => {
  const plan = ebayRefundPlan({
    reason: "not_as_described",
    fault: "seller",
    itemCents: 8999,
    shippingCents: 1370,
  });
  assert.equal(plan.refundCents, 10369);
  assert.equal(plan.includeOriginalShipping, true);
  assert.equal(plan.labelPaidBy, "seller");
  assert.equal(plan.deductionAllowed, false);
  const defective = mapEbayReturn({
    returnId: "5333006917",
    creationInfo: { reason: "DEFECTIVE_ITEM", reasonType: "SNAD", item: { sku: "11713" } },
    itemPrice: { value: 89.99 },
    originalShipping: { value: 13.7 },
    state: "RETURN_REQUESTED",
  });
  assert.equal(defective.fault, "seller");
  assert.equal(defective.refund_cents, 10369);
  assert.equal(defective.label_paid_by, "seller");
});

test("seller-paid return and replacement label costs are read from detail", () => {
  assert.equal(
    ebayLabelCostCents({
      detail: { returnShipmentInfo: { shippingLabelCost: { totalAmount: { value: "8.56" }, labelPaidBy: "SELLER" } } },
    }).cents,
    856,
  );
  assert.equal(
    ebayLabelCostCents({
      detail: { replacementShipmentInfo: { shippingLabelCost: { totalAmount: { value: "7.50" } } } },
    }).cents,
    750,
  );
});

test("a refunded eBay return stays Open for Mark received", () => {
  const row = mapEbayReturn({
    returnId: "99",
    orderId: "3-4",
    creationInfo: { reason: "ORDERED_ACCIDENTALLY", reasonType: "REMORSE", item: { sku: "99802" } },
    itemPrice: { value: 20 },
    state: "RETURN_CLOSED",
  });
  assert.equal(row.status, "requested");
  assert.equal(row.already_refunded, true);
  assert.equal(row.needs_decision, false);
  const inTransit = mapEbayReturn({
    returnId: "100",
    creationInfo: { reason: "DEFECTIVE_ITEM", reasonType: "SNAD", item: { sku: "99803" } },
    itemPrice: { value: 40 },
    state: "ITEM_SHIPPED",
  });
  assert.equal(inTransit.status, "in_transit");
  assert.equal(inTransit.already_refunded, false);
});

test("actual refund totals prefer eBay posted amounts", () => {
  assert.equal(
    ebayActualRefundCents({
      detail: { refundInfo: { actualRefundDetail: { totalAmount: { value: "58.47" } } } },
    }, 100),
    5847,
  );
  assert.equal(ebayReturnKind({ detail: { returnType: "REPLACEMENT" } }), "replacement");
  assert.equal(ebayReturnKind({ detail: { returnType: "MONEY_BACK" } }), "return");
});

test("RMA must be required so eBay cannot EBAY_RULE_AUTO_APPROVE returns", () => {
  assert.equal(rmaPreferenceNeedsUpdate(null), true);
  assert.equal(rmaPreferenceNeedsUpdate({ rmaRequired: false }), true);
  assert.equal(rmaPreferenceNeedsUpdate({ rmaRequired: true }), false);
});

test("a listing or policy write aimed at [REDACTED] or any non-selling account is refused", () => {
  assert.throws(
    () => assertEbaySellerWrite({ username: "[REDACTED]", role: "orders" }),
    /Refusing to change eBay listings|read-only|ikonikdeals2026/i,
  );
  assert.throws(
    () => assertEbaySellerWrite({ username: "someone-else", role: "selling" }),
    /ikonikdeals2026/,
  );
  assert.throws(
    () => assertEbaySellerWrite({ username: "ikonikdeals2026", role: "orders" }),
    /ikonikdeals2026/,
  );
  assert.equal(assertEbaySellerWrite({ username: "ikonikdeals2026", role: "selling" }).username, "ikonikdeals2026");
  assert.equal(ebayAccountFeedsFloorOrders({ username: "ikonikdeals2026", role: "selling" }), true);
  assert.equal(ebayAccountFeedsFloorOrders({ username: "[REDACTED]", role: "orders_only" }), false);
  assert.equal(ebayAccountFeedsFloorOrders({ username: "[REDACTED]", role: "selling" }), false);
});
