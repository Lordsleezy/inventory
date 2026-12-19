import test from 'node:test';
import assert from 'node:assert/strict';
import { orderBuyerLabel, orderBuyerMissingLabel } from './orderBuyer.ts';

test('eBay orders show the buyer username', () => {
  assert.equal(orderBuyerLabel({
    channel: 'ebay',
    buyer_name: 'Ryan Huguenin',
    buyer_username: 'voltage_electronics',
  }), 'voltage_electronics');
});

test('eBay orders fall back to the ship-to name when username is missing', () => {
  assert.equal(orderBuyerLabel({
    channel: 'eBay',
    buyer_name: 'Ryan Huguenin',
    buyer_username: null,
  }), 'Ryan Huguenin');
});

test('other channels keep the buyer name', () => {
  assert.equal(orderBuyerLabel({
    channel: 'depop',
    buyer_name: 'Depop buyer',
    buyer_username: 'ignored',
  }), 'Depop buyer');
});

test('missing eBay buyer copy asks for the username', () => {
  assert.equal(orderBuyerMissingLabel({ channel: 'ebay' }), 'No buyer username');
  assert.equal(orderBuyerMissingLabel({ channel: 'website' }), 'No buyer name');
});
