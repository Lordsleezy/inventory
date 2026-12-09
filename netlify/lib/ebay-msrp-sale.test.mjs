import test from "node:test";
import assert from "node:assert/strict";
import {
  centsToEbayAmount,
  markdownAmountOffBodies,
  markdownWindow,
  planMsrpSaleRow,
} from "./ebay-msrp-sale.mjs";

test("planMsrpSaleRow lists above fee-grossed sale", () => {
  const row = planMsrpSaleRow({
    sku: "11490",
    listingId: "820244178464",
    handwrittenCents: 9999,
    retailCents: 19999,
    currentEbayCents: 12999,
  });
  assert.equal(row.ok, Boolean(1));
  assert.ok(row.listCents > row.saleCents);
  assert.equal(row.listCents, 19999);
  assert.equal(row.amountOffCents, row.listCents - row.saleCents);
});

test("planMsrpSaleRow bumps list when MSRP is below sale", () => {
  const row = planMsrpSaleRow({
    sku: "1",
    listingId: "123",
    handwrittenCents: 5000,
    retailCents: 4000,
  });
  assert.equal(row.ok, Boolean(1));
  assert.ok(row.listCents > row.saleCents);
});

test("markdownAmountOffBodies groups identical offs", () => {
  const rows = [
    planMsrpSaleRow({ sku: "1", listingId: "111", handwrittenCents: 1999, retailCents: 4999 }),
    planMsrpSaleRow({ sku: "2", listingId: "222", handwrittenCents: 1999, retailCents: 4999 }),
    planMsrpSaleRow({ sku: "3", listingId: "333", handwrittenCents: 2999, retailCents: 7999 }),
  ];
  const { startDate, endDate } = markdownWindow(new Date("2026-12-08T12:00:00Z"), 45);
  const bodies = markdownAmountOffBodies({
    name: "Test",
    description: "Test sale",
    rows,
    startDate,
    endDate,
  });
  assert.ok(bodies.length >= 1);
  assert.equal(centsToEbayAmount(100), "1.00");
  for (const body of bodies) {
    assert.equal(body.marketplaceId, "EBAY_US");
    assert.ok(body.selectedInventoryDiscounts[0].discountBenefit.amountOffItem.value);
  }
});
