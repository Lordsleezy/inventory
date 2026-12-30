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

test('status labels wait on confirmation, then ask staff to confirm paid', () => {
  assert.match(payoutRequestStatusLabel('requested'), /Waiting on confirmation/i);
  assert.doesNotMatch(payoutRequestStatusLabel('requested'), /Paul/i);
  assert.match(payoutRequestStatusLabel('approved'), /Confirm paid/i);
  assert.match(payoutRequestStatusLabel('approved', 'paul'), /Waiting on confirmation/i);
});

test('Friday–Sunday nudge window', () => {
  // 2026-12-18 is a Friday in LA.
  assert.equal(isPayoutRequestNudgeDay(new Date('2026-12-18T20:00:00Z')), true);
  // 2026-12-16 is a Wednesday.
  assert.equal(isPayoutRequestNudgeDay(new Date('2026-12-16T20:00:00Z')), false);
});
