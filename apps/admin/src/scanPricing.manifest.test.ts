import test from 'node:test';
import assert from 'node:assert/strict';
import { manifestAskDollars, manifestAskFromRetailCents } from './scanPricing.ts';

test('manifest ask is exactly 10% off Unit Retail (sheet MSRP)', () => {
  assert.equal(manifestAskFromRetailCents(9999), 8999);
  assert.equal(manifestAskFromRetailCents(11899), 10709);
  assert.equal(manifestAskFromRetailCents(0), null);
  assert.equal(manifestAskFromRetailCents(null), null);
});

test('manifest ask dollars fill the receive price field', () => {
  assert.equal(manifestAskDollars(7999), '71.99');
  assert.equal(manifestAskDollars(10000), '90.00');
  assert.equal(manifestAskDollars(null), '');
});
