import test from 'node:test';
import assert from 'node:assert/strict';
import { groupOpenOrders } from '../../../shared/bundle-shipping.mjs';
import {
  ebayLineRepair,
  ebayLotSkus,
  orderRefundAmountCents,
  planEbayOrderLines,
  refundScope,
  trackingUploads,
} from '../../../shared/ebay-order-lines.mjs';

const order = (lines: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({
  orderId: '11-22-33',
  pricingSummary: { deliveryCost: { value: '12.00' }, priceSubtotal: { value: '30.00' } },
  lineItems: lines,
  ...extra,
});

test('a one-item order keeps one row, the legacy payment id, and the whole shipping charge', () => {
  const plan = planEbayOrderLines(order([
    { lineItemId: 'L1', sku: '100', lineItemCost: { value: '30.00' }, quantity: 1 },
  ]));
  assert.equal(plan.single, true);
  assert.equal(plan.plans.length, 1);
  assert.equal(plan.plans[0].paymentId, 'ebay:11-22-33');
  assert.equal(plan.plans[0].shipCents, 1200);
  assert.equal(plan.plans[0].itemCents, 3000);
  assert.equal(plan.plans[0].feeCents, Math.round(3000 * 0.1325) + 40);
});

test('a three-item order is three rows, one shipment, and one tracking upload', () => {
  const plan = planEbayOrderLines(order([
    { lineItemId: 'A', sku: '101', lineItemCost: { value: '10.00' }, quantity: 1 },
    { lineItemId: 'B', sku: '102', lineItemCost: { value: '20.00' }, quantity: 1 },
    { lineItemId: 'C', sku: '103', lineItemCost: { value: '5.00' }, quantity: 1 },
  ]), { weights: { '101': 1, '102': 1, '103': 1 } });
  assert.equal(plan.single, false);
  assert.equal(plan.plans.length, 3);
  assert.deepEqual(plan.plans.map((row) => row.sku), ['101', '102', '103']);
  assert.deepEqual(plan.plans.map((row) => row.paymentId), [
    'ebay:11-22-33:A', 'ebay:11-22-33:B', 'ebay:11-22-33:C',
  ]);
  const ship = plan.plans.reduce((sum, row) => sum + Number(row.shipCents), 0);
  assert.equal(ship, 1200);
  assert.equal(plan.plans[0].feeCents, Math.round(1000 * 0.1325) + 40);
  assert.equal(plan.plans[1].feeCents, Math.round(2000 * 0.1325));
  const rows = plan.plans.map((row) => ({
    id: String(row.sku), channel: 'ebay', order_no: plan.orderId, buyer_name: 'Ada',
    ship_line1: '1 Main', ship_city: 'Penryn', ship_region: 'CA', ship_postal: '95663',
    status: 'paid', fulfillment: 'ship',
  }));
  assert.equal(groupOpenOrders(rows).length, 1);
  assert.equal(trackingUploads(rows).length, 1);
});

test('re-importing does not insert another row when every SKU is already stored', () => {
  const plan = planEbayOrderLines(order([
    { lineItemId: 'A', sku: '101', lineItemCost: { value: '10.00' } },
    { lineItemId: 'B', sku: '102', lineItemCost: { value: '10.00' } },
  ]), { weights: { '101': 2, '102': 2 } });
  const existing = plan.plans.map((row) => ({
    sku: row.sku, payment_id: row.paymentId, shipping_cents: row.shipCents, status: 'paid',
  }));
  const repair = ebayLineRepair(plan.plans, existing);
  assert.equal(repair.inserts.length, 0);
  assert.equal(repair.shipping.length, 0);
});

test('an order that only recorded the first SKU gains the missing lines and gives back the extra shipping', () => {
  const plan = planEbayOrderLines(order([
    { lineItemId: 'A', sku: '101', lineItemCost: { value: '10.00' } },
    { lineItemId: 'B', sku: '102', lineItemCost: { value: '10.00' } },
    { lineItemId: 'C', sku: '103', lineItemCost: { value: '10.00' } },
  ]), { weights: { '101': 1, '102': 1, '103': 1 } });
  const repair = ebayLineRepair(plan.plans, [{
    id: 'row-1', sku: '101', payment_id: 'ebay:11-22-33', shipping_cents: 1200, status: 'paid',
  }]);
  assert.deepEqual(repair.inserts.map((row) => row.sku), ['102', '103']);
  assert.equal(repair.shipping.length, 1);
  assert.equal(repair.shipping[0].sku, '101');
  assert.equal(repair.shipping[0].from_cents, 1200);
  assert.equal(repair.shipping[0].shipping_cents, 400);
});

test('a refund on one line does not name the other lines', () => {
  const partial = order([
    { lineItemId: 'A', sku: '101', refunds: [{ refundId: 'R1' }] },
    { lineItemId: 'B', sku: '102', refunds: [] },
    { lineItemId: 'C', sku: '103' },
  ], { orderPaymentStatus: 'PARTIALLY_REFUNDED' });
  assert.deepEqual(refundScope(partial), { scope: 'lines', skus: ['101'] });
  assert.deepEqual(refundScope({ ...partial, orderPaymentStatus: 'FULLY_REFUNDED' }), { scope: 'order', skus: [] });
  assert.deepEqual(
    refundScope({ ...partial, lineItems: partial.lineItems?.map((line) => ({ ...line, refunds: [] })) }),
    { scope: 'amount', skus: [] },
  );
});

test('amount-only partial refunds sum paymentSummary refunds', () => {
  const cents = orderRefundAmountCents({
    orderPaymentStatus: 'PARTIALLY_REFUNDED',
    paymentSummary: { refunds: [{ amount: { value: '10.00' } }, { amount: { value: '2.50' } }] },
    lineItems: [{ sku: '101' }],
  });
  assert.equal(cents, 1250);
  assert.deepEqual(
    refundScope({
      orderPaymentStatus: 'PARTIALLY_REFUNDED',
      lineItems: [{ sku: '101' }],
      paymentSummary: { refunds: [{ amount: { value: '10.00' } }] },
    }),
    { scope: 'amount', skus: [] },
  );
});

test('a dollar partial on lineItems.refunds is amount scope, not a line void', () => {
  // eBay often stamps PARTIALLY_REFUNDED with refunds[] on the only line.
  // That is a price concession, not "cancel this SKU / restock".
  assert.deepEqual(
    refundScope({
      orderPaymentStatus: 'PARTIALLY_REFUNDED',
      cancelStatus: { cancelState: 'NONE_REQUESTED' },
      lineItems: [{
        sku: '12547',
        lineItemCost: { value: '50.0' },
        total: { value: '50.0' },
        lineItemFulfillmentStatus: 'NOT_STARTED',
        refunds: [{ amount: { value: '10.0' }, refundId: '5213203201' }],
      }],
      paymentSummary: { refunds: [{ amount: { value: '8.65' } }] },
    }),
    { scope: 'amount', skus: [] },
  );
  assert.deepEqual(
    refundScope({
      orderPaymentStatus: 'PARTIALLY_REFUNDED',
      lineItems: [{
        sku: '12547',
        lineItemCost: { value: '50.0' },
        refunds: [{ amount: { value: '50.0' } }],
      }],
    }),
    { scope: 'lines', skus: ['12547'] },
  );
});

test('ebayLotSkus reads combined lot SKUs only', () => {
  assert.deepEqual(ebayLotSkus('11869-11863'), ['11869', '11863']);
  assert.deepEqual(ebayLotSkus('11869'), []);
  assert.deepEqual(ebayLotSkus('11869-11869'), []);
  assert.deepEqual(ebayLotSkus('DS-00001-Black-10'), []);
  assert.deepEqual(ebayLotSkus('89032-3'), []);
  assert.deepEqual(ebayLotSkus(null), []);
});
