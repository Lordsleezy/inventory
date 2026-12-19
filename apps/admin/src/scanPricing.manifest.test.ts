import test from 'node:test';
import assert from 'node:assert/strict';
import {
  askIsBlank,
  manifestAskDollars,
  manifestAskFromRetailCents,
  usedAskFromMsrpCents,
  suggestAskCents,
  priceFloorCents,
} from './scanPricing.ts';

test('manifest ask is exactly 10% off Unit Retail for New/Open box', () => {
  assert.equal(manifestAskFromRetailCents(9999), 8999);
  assert.equal(manifestAskFromRetailCents(11899), 10709);
  assert.equal(manifestAskFromRetailCents(9999, 'Open box'), 8999);
  assert.equal(manifestAskFromRetailCents(0), null);
  assert.equal(manifestAskFromRetailCents(null), null);
});

test('used MSRP is 30% off at any price point', () => {
  assert.equal(usedAskFromMsrpCents(9999, 'Used - Good'), 6999);
  assert.equal(manifestAskFromRetailCents(9999, 'Used - Good'), 6999);
  assert.equal(manifestAskFromRetailCents(7999, 'Excellent'), 5599);
  assert.equal(usedAskFromMsrpCents(10000, 'Used - Good'), 7000);
  assert.equal(usedAskFromMsrpCents(16999, 'Used - Good'), 11899);
  assert.equal(manifestAskFromRetailCents(16999, 'Used - Good'), 11899);
  assert.equal(manifestAskFromRetailCents(16999, 'Open box'), 15299);
  const floor = priceFloorCents({ costCents: 900 });
  assert.equal(suggestAskCents(9999, floor, 'Used - Good'), 6999);
});

test('manifest ask dollars fill the receive price field', () => {
  assert.equal(manifestAskDollars(7999), '71.99');
  assert.equal(manifestAskDollars(7999, 'Used - Good'), '55.99');
  assert.equal(manifestAskDollars(10000), '90.00');
  assert.equal(manifestAskDollars(16999, 'Used - Good'), '118.99');
  assert.equal(manifestAskDollars(null), '');
});

test('askIsBlank treats empty and zero placeholders as blank', () => {
  assert.equal(askIsBlank(''), !!1); // pragma: allowlist secret
  assert.equal(askIsBlank('0.00'), !!1); // pragma: allowlist secret
  assert.equal(askIsBlank('0'), !!1); // pragma: allowlist secret
  assert.equal(askIsBlank('71.99'), !!0); // pragma: allowlist secret
});
