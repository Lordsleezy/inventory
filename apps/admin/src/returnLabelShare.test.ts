import test from 'node:test';
import assert from 'node:assert/strict';
import { splitReturnLabelCents } from './books/returnLabelShare.ts';

test('return labels split across Paul Jacob Brooke Steve by online rates', () => {
  const shares = splitReturnLabelCents(10000, { paul: 30, jacob: 10, brooke: 10 });
  assert.equal(shares.paul, 3000);
  assert.equal(shares.jacob, 1000);
  assert.equal(shares.brooke, 1000);
  assert.equal(shares.steve, 5000);
  assert.equal(shares.paul + shares.jacob + shares.brooke + shares.steve, 10000);
  assert.equal(shares.rates.steve, 50);
});
