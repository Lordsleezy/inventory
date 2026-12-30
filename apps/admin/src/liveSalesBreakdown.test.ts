import assert from 'node:assert/strict';
import { liveSalesBreakdown, unmatchedSalesLines } from './liveSalesBreakdown.ts';

{
  const summary = liveSalesBreakdown(
    [
      {
        ticket_key: 'a',
        sold_at: '2026-12-09T20:00:00Z',
        channel: 'ebay',
        sku: '1001',
        price_cents: 10000,
        tax_cents: 800,
        card_fee_cents: 0,
        cost_cents: 4000,
        profit_cents: 3500,
        channel_fee_cents: 1200,
        processing_fee_cents: 0,
        ship_cost_cents: 900,
        ship_cost_source: 'ebay',
        shipping_cents: 0,
        tax_collected_cents: 800,
      },
      {
        ticket_key: 'b',
        sold_at: '2026-12-09T18:00:00Z',
        channel: 'floor',
        price_cents: 5000,
        tax_cents: 400,
        card_fee_cents: 150,
        cost_cents: 2000,
        profit_cents: 2500,
        channel_fee_cents: 0,
        processing_fee_cents: 150,
        ship_cost_cents: 0,
        shipping_cents: 0,
        tax_collected_cents: 400,
      },
      {
        ticket_key: 'c',
        sold_at: '2026-12-08T18:00:00Z',
        channel: 'ebay',
        sku: '1001',
        price_cents: 2000,
        tax_cents: 0,
        cost_cents: null,
        profit_cents: null,
        channel_fee_cents: 200,
        ship_cost_cents: 500,
        ship_cost_source: 'ebay|pending:110',
        shipping_cents: 600,
      },
      {
        ticket_key: 'd',
        sold_at: '2026-12-09T21:00:00Z',
        channel: 'ebay',
        sku: '1001',
        price_cents: 3000,
        tax_cents: 0,
        cost_cents: 1000,
        profit_cents: 1500,
        channel_fee_cents: 300,
        ship_cost_cents: 0,
        ship_cost_source: 'none',
        shipping_cents: 0,
      },
      {
        ticket_key: 'e',
        sold_at: '2026-12-09T22:00:00Z',
        channel: 'ebay',
        sku: '1002',
        price_cents: 4000,
        tax_cents: 0,
        cost_cents: 1200,
        profit_cents: 2000,
        channel_fee_cents: 400,
        ship_cost_cents: 1800,
        ship_cost_source: 'estimated',
        shipping_cents: 0,
      },
    ],
    {
      '1001': { weight_lb: 1, length_in: 10, width_in: 8, height_in: 4 },
    },
  );

  assert.equal(summary.orders, 5);
  assert.equal(summary.sales, 10000 + 800 + 5000 + 400 + 2000 + 3000 + 4000);
  assert.equal(summary.itemCost, null);
  assert.equal(summary.pendingCost, 1);
  assert.equal(summary.profit, 3500 + 2500 + 1500 + 2000);
  assert.equal(summary.marketplaceFees, 1200 + 200 + 300 + 400);
  assert.equal(summary.cardFees, 150);
  assert.equal(summary.processingFees, 150);
  // Bought labels only (a + c); estimated (e) and weight guess (d) are separate.
  assert.equal(summary.shippingCost, 900 + 500);
  // Ticket c paid buyer shipping, so only d and e stay in est. shipping.
  // d is Pirate Ship under $6.50. e falls back to the $18.00 quote, also Pirate Ship.
  assert.equal(summary.estShippingCost, 631 + 1746);
  assert.equal(summary.estShippingOrders, 2);
  assert.equal(summary.buyerShipProfit, 600 - 500);
  assert.equal(summary.estCombinedProfitAfterShipping, null);
  assert.equal(summary.pendingLabelCredit, 110);
  assert.equal(summary.buyerShipping, 600);
  assert.equal(summary.taxCollected, 800 + 400);
}

{
  // Dec 23 shape: one labeled eBay order and Depop orders whose labels Depop provides.
  const summary = liveSalesBreakdown(
    [
      {
        ticket_key: 'ice',
        sold_at: '2026-12-23T17:45:25Z',
        channel: 'ebay',
        sku: '11407',
        price_cents: 12414,
        cost_cents: 900,
        profit_cents: 4651,
        channel_fee_cents: 1711,
        ship_cost_cents: 5152,
        ship_cost_source: 'shippo',
        shipping_cents: 0,
      },
      {
        ticket_key: 'soap',
        sold_at: '2026-12-23T20:00:00Z',
        channel: 'depop',
        sku: '11524',
        price_cents: 1300,
        cost_cents: 900,
        profit_cents: 285,
        channel_fee_cents: 115,
        ship_cost_cents: 0,
        ship_cost_source: 'none',
        shipping_cents: 0,
      },
    ],
    {
      '11407': { weight_lb: 48, length_in: 46, width_in: 20, height_in: 18 },
      '11524': { weight_lb: 4.06, length_in: 12, width_in: 10, height_in: 6 },
    },
  );
  assert.equal(summary.orders, 2);
  assert.equal(summary.shippingCost, 5152);
  assert.equal(summary.estShippingCost, 0);
  assert.equal(summary.estShippingOrders, 0);
  // 12414 + 1300 - 1800 cost - 1826 fees - 5152 label. Depop label estimate is not deducted.
  assert.equal(summary.estProfitAfterLabels, 12414 + 1300 - 1800 - 1826 - 5152);
  assert.equal(summary.estCombinedProfitAfterShipping, summary.estProfitAfterLabels);
}

{
  const extra = unmatchedSalesLines([
    { id: 'o1', ticket_key: 'unmatched:o1', sku: 'LOT-A', channel: 'ebay', at: '2026-12-30T03:01:25+00:00', price_cents: 5000, fee_cents: 650, match_status: 'unmatched' },
    { id: 'o2', sku: '11925', channel: 'ebay', at: '2026-12-30T01:00:00+00:00', price_cents: 2199, match_status: 'already_sold' },
    { id: 'o3', sku: 'DS-00001-Black-10', channel: 'ebay', at: '2026-12-30T01:00:00+00:00', price_cents: 299, match_status: 'unmatched' },
  ]);
  assert.equal(extra.length, 1);
  assert.deepEqual(unmatchedSalesLines(null), []);
  const summary = liveSalesBreakdown([
    { ticket_key: 'sale:1', sold_at: '2026-12-29T17:01:35+00:00', channel: 'ebay', price_cents: 1699, cost_cents: 500, profit_cents: 900, channel_fee_cents: 221 },
    ...extra,
  ]);
  assert.equal(summary.orders, 2);
  assert.equal(summary.sales, 6699);
  assert.equal(summary.marketplaceFees, 871);
  assert.equal(summary.list[0].key, 'unmatched:o1');
  assert.equal(summary.list[0].needsMatch, !!1);
  assert.equal(summary.list[1].needsMatch, !!0);
}

console.log('liveSalesBreakdown.test.ts: ok');
