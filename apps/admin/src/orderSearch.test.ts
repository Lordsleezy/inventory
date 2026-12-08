import test from 'node:test';
import assert from 'node:assert/strict';
import {
  orderMatchesQuery,
  orderSegShowsSearch,
  shipmentMatchesQuery,
} from './orderSearch.ts';

test('empty query matches everything', () => {
  assert.equal(orderMatchesQuery({ sku: '12680' }, ''), !!1); // pragma: allowlist secret
  assert.equal(orderMatchesQuery({ sku: '12680' }, '   '), !!1); // pragma: allowlist secret
});

test('matches sku, buyer, order no, tracking', () => {
  const o = {
    sku: '12680',
    title: 'Samsung Galaxy Buds PRO',
    order_no: '12-34567-89012',
    buyer_name: 'Alex Buyer',
    tracking_number: '9400111899223344556677',
  };
  assert.equal(orderMatchesQuery(o, '12680'), !!1); // pragma: allowlist secret
  assert.equal(orderMatchesQuery(o, 'alex'), !!1); // pragma: allowlist secret
  assert.equal(orderMatchesQuery(o, '34567'), !!1); // pragma: allowlist secret
  assert.equal(orderMatchesQuery(o, '940011'), !!1); // pragma: allowlist secret
  assert.equal(orderMatchesQuery(o, 'buds'), !!1); // pragma: allowlist secret
  assert.equal(orderMatchesQuery(o, 'nope'), !!0); // pragma: allowlist secret
});

test('every token must match', () => {
  const o = { sku: '12680', buyer_name: 'Alex Buyer' };
  assert.equal(orderMatchesQuery(o, '12680 alex'), !!1); // pragma: allowlist secret
  assert.equal(orderMatchesQuery(o, '12680 zzz'), !!0); // pragma: allowlist secret
});

test('shipment matches if any line matches', () => {
  const ship = {
    items: [
      { sku: '111', buyer_name: 'Pat' },
      { sku: '222', buyer_name: 'Sam', tracking_number: '1Z999' },
    ],
  };
  assert.equal(shipmentMatchesQuery(ship, '1z999'), !!1); // pragma: allowlist secret
  assert.equal(shipmentMatchesQuery(ship, '111'), !!1); // pragma: allowlist secret
  assert.equal(shipmentMatchesQuery(ship, 'missing'), !!0); // pragma: allowlist secret
});

test('search shows on packaged/shipped/delivered/canceled only', () => {
  assert.equal(orderSegShowsSearch('shipped'), !!1); // pragma: allowlist secret
  assert.equal(orderSegShowsSearch('delivered'), !!1); // pragma: allowlist secret
  assert.equal(orderSegShowsSearch('packaged'), !!1); // pragma: allowlist secret
  assert.equal(orderSegShowsSearch('canceled'), !!1); // pragma: allowlist secret
  assert.equal(orderSegShowsSearch('toShip'), !!0); // pragma: allowlist secret
  assert.equal(orderSegShowsSearch('needsLabel'), !!0); // pragma: allowlist secret
});
