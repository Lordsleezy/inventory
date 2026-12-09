import assert from 'node:assert/strict';
import { liveSalesBreakdown } from './liveSalesBreakdown.ts';

{
  const summary = liveSalesBreakdown([
    {
      ticket_key: 'a',
      sold_at: '2026-12-09T20:00:00Z',
      channel: 'ebay',
      price_cents: 10000,
      tax_cents: 800,
      card_fee_cents: 0,
      cost_cents: 4000,
      profit_cents: 3500,
      channel_fee_cents: 1200,
      processing_fee_cents: 0,
      ship_cost_cents: 900,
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
      price_cents: 2000,
      tax_cents: 0,
      cost_cents: null,
      profit_cents: null,
      channel_fee_cents: 200,
      ship_cost_cents: 500,
      ship_cost_source: 'ebay|pending:110',
      shipping_cents: 600,
    },
  ]);

  assert.equal(summary.orders, 3);
  assert.equal(summary.sales, 10000 + 800 + 5000 + 400 + 2000);
  assert.equal(summary.itemCost, null);
  assert.equal(summary.pendingCost, 1);
  assert.equal(summary.profit, 3500 + 2500);
  assert.equal(summary.marketplaceFees, 1200 + 200);
  assert.equal(summary.cardFees, 150);
  assert.equal(summary.processingFees, 150);
  assert.equal(summary.shippingCost, 900 + 500);
  assert.equal(summary.pendingLabelCredit, 110);
  assert.equal(summary.buyerShipping, 600);
  assert.equal(summary.taxCollected, 800 + 400);
}

console.log('liveSalesBreakdown.test.ts: ok');
