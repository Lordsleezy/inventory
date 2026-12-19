import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('payout request migration wires Paul-final mark paid', () => {
  const sql = readFileSync(
    new URL('../../../supabase/migrations/20261231170000_payout_request_workflow.sql', import.meta.url),
    'utf8',
  );
  assert.match(sql, /portal_payout_request_create/);
  assert.match(sql, /portal_payout_request_review/);
  assert.match(sql, /portal_payout_request_staff_confirm/);
  assert.match(sql, /portal_payout_request_mark_paid/);
  assert.match(sql, /portal_payout_payments/);
  assert.match(sql, /payout_request/);
  assert.match(sql, /staff_confirmed/);
});

test('dispatch alerts notify Paul only for payout_request', () => {
  const src = readFileSync(new URL('../../../netlify/functions/dispatch-alerts.mjs', import.meta.url), 'utf8');
  assert.match(src, /payout_request/);
  assert.match(src, /portal_admins/);
  assert.match(src, /\\bsteve\\b/i);
});

test('Paul payout request queue stays visible when empty', () => {
  const src = readFileSync(new URL('./PayoutRequestQueue.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /if \(!rows\.length && !error\) return null/);
  assert.match(src, /No open requests yet/);
  assert.match(src, /Request payout/);
  assert.match(src, /Confirm paid/);
  assert.match(src, /You confirm it was paid and the amount/);
  assert.doesNotMatch(src, /Approve \(tell Steve\)/);
  assert.doesNotMatch(src, /Waiting for them to confirm/);
});

test('staff do not confirm paid back to Paul', () => {
  const src = readFileSync(new URL('./StaffPayoutActions.tsx', import.meta.url), 'utf8');
  assert.match(src, /Waiting for Paul to confirm it was paid/);
  assert.doesNotMatch(src, /Confirm I got paid/);
});

test('Paul can mark a request paid without a staff confirm step', () => {
  const sql = readFileSync(
    new URL('../../../supabase/migrations/20261231177000_payout_paul_confirm_only.sql', import.meta.url),
    'utf8',
  );
  assert.match(sql, /status not in \('requested', 'approved', 'held', 'staff_confirmed'\)/);
});
