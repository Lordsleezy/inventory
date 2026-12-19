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

test('status labels keep Paul as the one who confirms paid', () => {
  assert.match(payoutRequestStatusLabel('requested'), /Waiting for Paul to confirm paid/i);
  assert.match(payoutRequestStatusLabel('approved', 'paul'), /Confirm paid/i);
  assert.doesNotMatch(payoutRequestStatusLabel('approved', 'paul'), /Steve|confirm paid paid/i);
});

test('Friday–Sunday nudge window', () => {
  // 2026-12-18 is a Friday in LA.
  assert.equal(isPayoutRequestNudgeDay(new Date('2026-12-18T20:00:00Z')), true);
  // 2026-12-16 is a Wednesday.
  assert.equal(isPayoutRequestNudgeDay(new Date('2026-12-16T20:00:00Z')), false);
});
