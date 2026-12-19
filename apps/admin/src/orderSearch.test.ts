import test from 'node:test';
import assert from 'node:assert/strict';
import {
  orderMatchesQuery,
  orderSegShowsSearch,
  shipmentMatchesQuery,
} from './orderSearch.ts';

test('empty query matches everything', () => {
  assert.equal(orderMatchesQuery({ sku: '12680' }, ''), true);
  assert.equal(orderMatchesQuery({ sku: '12680' }, '   '), true);
});

test('matches sku, buyer, order no, tracking', () => {
  const o = {
    sku: '12680',
    title: 'Samsung Galaxy Buds PRO',
    order_no: '12-34567-89012',
    buyer_name: 'Alex Buyer',
    buyer_username: 'alexbuys',
    tracking_number: '9400111899223344556677',
  };
  assert.equal(orderMatchesQuery(o, '12680'), true);
  assert.equal(orderMatchesQuery(o, 'alex'), true);
  assert.equal(orderMatchesQuery(o, 'alexbuys'), true);
  assert.equal(orderMatchesQuery(o, '34567'), true);
  assert.equal(orderMatchesQuery(o, '940011'), true);
  assert.equal(orderMatchesQuery(o, 'buds'), true);
  assert.equal(orderMatchesQuery(o, 'nope'), false);
});

test('every token must match', () => {
  const o = { sku: '12680', buyer_name: 'Alex Buyer' };
  assert.equal(orderMatchesQuery(o, '12680 alex'), true);
  assert.equal(orderMatchesQuery(o, '12680 zzz'), false);
});

test('shipment matches if any line matches', () => {
  const ship = {
    items: [
      { sku: '111', buyer_name: 'Pat' },
      { sku: '222', buyer_name: 'Sam', tracking_number: '1Z999' },
    ],
  };
  assert.equal(shipmentMatchesQuery(ship, '1z999'), true);
  assert.equal(shipmentMatchesQuery(ship, '111'), true);
  assert.equal(shipmentMatchesQuery(ship, 'missing'), false);
});

test('search shows on packaged/shipped/delivered/canceled only', () => {
  assert.equal(orderSegShowsSearch('shipped'), true);
  assert.equal(orderSegShowsSearch('delivered'), true);
  assert.equal(orderSegShowsSearch('packaged'), true);
  assert.equal(orderSegShowsSearch('canceled'), true);
  assert.equal(orderSegShowsSearch('toShip'), false);
  assert.equal(orderSegShowsSearch('needsLabel'), false);
});
