import test from 'node:test';
import assert from 'node:assert/strict';
import { personReturnCosts, onlineRatesFromCfg, ratesForPeriod, splitReturnLabelCents, splitStaffRefundCents } from './books/returnLabelShare.ts';
import { returnCountsInProfit } from './books/profitSheet.ts';

test('personReturnCosts: labels include Steve leftover; refund clawback is staff-only', () => {
  const rows = personReturnCosts(10000, 20000, { paul: 30, jacob: 10, brooke: 10 });
  const by = Object.fromEntries(rows.map((row) => [row.person, row]));
  assert.equal(by.Paul.return_label_cents, 3000);
  assert.equal(by.Paul.return_refund_cents, 12000); // 30/50 of 20000
  assert.equal(by.Jacob.return_refund_cents, 4000); // 10/50
  assert.equal(by.Brooke.return_refund_cents, 4000); // 10/50
  assert.equal(by.Steve.return_label_cents, 5000);
  assert.equal(by.Steve.return_refund_cents, 0);
  assert.equal(by.Steve.total_cents, 5000);
  assert.equal(rows.reduce((n, row) => n + row.return_refund_cents, 0), 20000);
});

test('ratesForPeriod drops Brooke when she earned nothing this month', () => {
  assert.deepEqual(ratesForPeriod({ paul: 30, jacob: 10, brooke: 10 }, 0), { paul: 30, jacob: 10, brooke: 0 });
  assert.deepEqual(ratesForPeriod({ paul: 30, jacob: 10, brooke: 10 }, 500), { paul: 30, jacob: 10, brooke: 10 });
  const nov = personReturnCosts(8031, 0, ratesForPeriod({ paul: 30, jacob: 10, brooke: 10 }, 0));
  const brooke = nov.find((row) => row.person === 'Brooke');
  const steve = nov.find((row) => row.person === 'Steve');
  assert.equal(brooke?.return_label_cents, 0);
  assert.equal(brooke?.total_cents, 0);
  assert.equal(steve?.return_label_cents, Math.round(8031 * 0.6));
});

test('online rates fall back to defaults when cfg is empty', () => {
  assert.deepEqual(onlineRatesFromCfg({ pct: 0, jacobPct: 0, brookePct: 0 }), { paul: 30, jacob: 10, brooke: 10 });
  assert.deepEqual(onlineRatesFromCfg({ pct: 30, jacobPct: 10, brookePct: 10 }), { paul: 30, jacob: 10, brooke: 10 });
});

test('staff net commission subtracts return labels only; refund share is listed separately', () => {
  const returns = [
    { status: 'closed', refund_cents: 10000, return_label_cents: 1000 },
    { status: 'requested', refund_cents: 5000, return_label_cents: 0 },
  ];
  const labelTotal = returns.reduce((n, row) => n + Number(row.return_label_cents || 0), 0);
  const refundTotal = returns.filter(returnCountsInProfit).reduce((n, row) => n + Number(row.refund_cents || 0), 0);
  assert.equal(labelTotal, 1000);
  assert.equal(refundTotal, 10000);
  const costs = personReturnCosts(labelTotal, refundTotal, onlineRatesFromCfg({ pct: 30, jacobPct: 10, brookePct: 10 }));
  const paul = costs.find((row) => row.person === 'Paul');
  const steve = costs.find((row) => row.person === 'Steve');
  const gross = 5000;
  const net = Math.max(0, gross - (paul?.return_label_cents || 0));
  assert.equal(paul?.return_label_cents, 300);
  assert.equal(paul?.return_refund_cents, 6000); // 30/50 of 10000
  assert.equal(steve?.return_refund_cents, 0);
  assert.equal(net, 4700);
  assert.equal(splitReturnLabelCents(1000, { paul: 30, jacob: 10, brooke: 10 }).steve, 500);
  assert.equal(splitStaffRefundCents(10000, { paul: 30, jacob: 10, brooke: 0 }).paul, 7500);
});
