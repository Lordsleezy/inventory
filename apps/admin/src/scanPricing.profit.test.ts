import test from 'node:test';
import assert from 'node:assert/strict';
import {
  askWithEbayFeePassedThrough,
  ebayFeeCents,
  pickMsrpCents,
  profitAfterFeesCents,
} from './scanPricing.ts';
import { listingLink } from './listingLink.ts';

test('ebay fee uses 13.6% plus 40¢', () => {
  assert.equal(ebayFeeCents(2000), Math.round(2000 * 0.136) + 40);
});

test('profit after fees waits for cost', () => {
  assert.equal(profitAfterFeesCents(2000, null), null);
  assert.equal(profitAfterFeesCents(2000, 500), 2000 - 500 - ebayFeeCents(2000));
});

test('buyer-pays-fee gross-up covers 13.6% + 40¢ and ends .99', () => {
  const ask = askWithEbayFeePassedThrough(2999);
  assert.equal(ask % 100, 99);
  assert.ok(ask - ebayFeeCents(ask) >= 2999 - 1);
});

test('pickMsrpCents takes the first positive candidate', () => {
  assert.equal(pickMsrpCents(0, null, 4599, 5000), 4599);
  assert.equal(pickMsrpCents(null, 0, undefined), null);
});

test('listing links prefer raw URLs and build eBay item URLs', () => {
  assert.equal(listingLink('depop', 'https://www.depop.com/products/x/'), 'https://www.depop.com/products/x/');
  assert.equal(listingLink('ebay', '123456789012'), 'https://www.ebay.com/itm/123456789012');
  assert.equal(listingLink('website', null), null);
});
