import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isOpenPayoutRequest,
  isPayoutRequestNudgeDay,
  payoutRequestStatusLabel,
} from './payoutRequests.ts';

test('open payout statuses', () => {
  assert.equal(isOpenPayoutRequest('requested'), true);
  assert.equal(isOpenPayoutRequest('staff_confirmed'), true);
  assert.equal(isOpenPayoutRequest('paid'), false);
  assert.equal(isOpenPayoutRequest('rejected'), false);
});

test('status labels keep Paul as final step', () => {
  assert.match(payoutRequestStatusLabel('staff_confirmed'), /waiting on Paul/i);
  assert.match(payoutRequestStatusLabel('approved'), /Steve/i);
  assert.match(payoutRequestStatusLabel('staff_confirmed', 'paul'), /They confirmed paid/i);
  assert.doesNotMatch(payoutRequestStatusLabel('staff_confirmed', 'paul'), /^You confirmed/i);
  assert.match(payoutRequestStatusLabel('requested', 'paul'), /Needs your review/i);
});

test('Friday–Sunday nudge window', () => {
  // 2026-12-18 is a Friday in LA.
  assert.equal(isPayoutRequestNudgeDay(new Date('2026-12-18T20:00:00Z')), true);
  // 2026-12-16 is a Wednesday.
  assert.equal(isPayoutRequestNudgeDay(new Date('2026-12-16T20:00:00Z')), false);
});
