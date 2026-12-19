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
  assert.match(src, /payoutRequestStatusLabel\(row\.status, 'paul'\)/);
  assert.match(src, /row\.status === 'staff_confirmed'/);
  assert.doesNotMatch(src, /staff_confirmed' \|\| row\.status === 'approved'/);
});

test('staff confirm waits until Paul approves', () => {
  const src = readFileSync(new URL('./StaffPayoutActions.tsx', import.meta.url), 'utf8');
  assert.match(src, /open\.status === 'approved'/);
  assert.doesNotMatch(src, /approved' \|\| open\.status === 'requested'/);
});

test('confirm-order migration requires approve then staff confirm before mark paid', () => {
  const sql = readFileSync(
    new URL('../../../supabase/migrations/20261231176000_payout_request_confirm_order.sql', import.meta.url),
    'utf8',
  );
  assert.match(sql, /status is distinct from 'approved'/);
  assert.match(sql, /status is distinct from 'staff_confirmed'/);
});
