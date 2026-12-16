import test from 'node:test';
import assert from 'node:assert/strict';
import { viewerIsBrooke, viewerIsJacob, viewerIsPaul } from './books/personMerge.ts';
import { formatPayoutDue } from './homePayoutDue.ts';

const money = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n / 100);

test('the payout box is for Jacob and Brooke', () => {
  assert.equal(viewerIsJacob('Jacob', 'jacob.store@employees.floor.local'), true);
  assert.equal(viewerIsJacob('', 'jacob.store@employees.floor.local'), true);
  assert.equal(viewerIsJacob('Paul', 'pgg124@gmail.com'), false);
  assert.equal(viewerIsJacob('Steve', 'steve@openboxindustries.com'), false);
  assert.equal(viewerIsBrooke('Brooke', 'brooke@employees.floor.local'), true);
  assert.equal(viewerIsBrooke('Jacob', 'jacob.store@employees.floor.local'), false);
  assert.equal(viewerIsBrooke('Paul', 'pgg124@gmail.com'), false);
  assert.equal(viewerIsPaul('Paul', 'paul@openboxindustries.com'), true);
  assert.equal(viewerIsPaul('Jacob', 'jacob.store@employees.floor.local'), false);
  assert.equal(viewerIsPaul('Brooke', 'brooke@employees.floor.local'), false);
  assert.equal(viewerIsPaul('Admin', 'admin@openboxindustries.com'), false);
});

test('Jacob payout box shows a real minus when the balance is negative', () => {
  assert.equal(formatPayoutDue(1250, money), '$12.50');
  assert.equal(formatPayoutDue(-1250, money), '-$12.50');
  assert.equal(formatPayoutDue(0, money), '$0.00');
});
