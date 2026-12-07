import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMoneyMonths, negativeStartBalanceNote } from './books/moneyMonths.ts';

test('payout months use earned sales and real Steve take-outs, not refund weeks', () => {
  const stores = buildMoneyMonths(
    '2026-11-01',
    '2026-11-30',
    [{ account: 'ebay', balance_cents: 274624, available_cents: 37598 }, { account: 'depop', balance_cents: 85624 }],
    {
      ebay: [
        { id: 'e1', at: '2026-11-10T12:00:00Z', direction: 'in', amount_cents: 450517, reason: 'sales', note: '' },
        { id: 'e2', at: '2026-11-12T12:00:00Z', direction: 'out', amount_cents: -(25000 + 504), reason: 'sales', note: 'Refunds' },
        { id: 'e3', at: '2026-11-03T12:00:00Z', direction: 'out', amount_cents: 42144, reason: 'other', note: 'auto payout', auto: !!1 }, // pragma: allowlist secret
      ],
      depop: [
        { id: 'd1', at: '2026-11-13T12:00:00Z', direction: 'out', amount_cents: 4226, reason: 'count_correction', note: 'counted' },
        { id: 'd2', at: '2026-11-20T12:00:00Z', direction: 'in', amount_cents: 66345, reason: 'sales', note: '' },
      ],
    },
    {
      start: [{ account: 'ebay', balance_cents: 100000 }],
      end: [{ account: 'ebay', balance_cents: 274624 }, { account: 'depop', balance_cents: 85624 }],
    },
  );
  const ebay = stores.find((s) => s.account === 'ebay');
  const depop = stores.find((s) => s.account === 'depop');
  assert.equal(ebay?.start_balance_cents, 100000);
  assert.equal(ebay?.money_earned_cents, 450517 - 25504);
  assert.equal(ebay?.paid_to_steve_cents, 42144);
  assert.equal(ebay?.end_balance_cents, 274624);
  assert.equal(ebay?.transfers.length, 1);
  assert.equal(depop?.paid_to_steve_cents, 0);
  assert.equal(depop?.money_earned_cents, 66345);
  assert.match(depop?.note || '', /No Depop payout/);
  assert.doesNotMatch(ebay?.note || '', /negative/i);
});

test('negative eBay starting balance explains labels and fees for the accountant', () => {
  const stores = buildMoneyMonths(
    '2026-11-01',
    '2026-11-30',
    [{ account: 'ebay', balance_cents: 50000, available_cents: 1000 }],
    {
      ebay: [
        { id: 'e1', at: '2026-11-10T12:00:00Z', direction: 'in', amount_cents: 200000, reason: 'sales', note: '' },
        { id: 'e2', at: '2026-11-05T12:00:00Z', direction: 'out', amount_cents: 80000, reason: 'other', note: 'payout' },
      ],
    },
    {
      start: [{ account: 'ebay', balance_cents: -25504 }],
      end: [{ account: 'ebay', balance_cents: 50000 }],
    },
  );
  const ebay = stores.find((s) => s.account === 'ebay');
  assert.equal(ebay?.start_balance_cents, -25504);
  assert.match(ebay?.note || '', /shipping labels/i);
  assert.match(ebay?.note || '', /not a bank overdraft/i);
  assert.match(negativeStartBalanceNote('ebay', -25504, !!1), /estimated/i); // pragma: allowlist secret
});
