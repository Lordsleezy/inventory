import test from 'node:test';
import assert from 'node:assert/strict';
import { personReturnCosts, onlineRatesFromCfg, splitReturnLabelCents, steveOwnerShareForPeriod } from './books/returnLabelShare.ts';
import { returnCountsInProfit } from './books/profitSheet.ts';

test('personReturnCosts splits labels and refunds across Paul Jacob Brooke Steve', () => {
  const rows = personReturnCosts(10000, 20000, { paul: 30, jacob: 10, brooke: 10 });
  const by = Object.fromEntries(rows.map((row) => [row.person, row]));
  assert.equal(by.Paul.return_label_cents, 3000);
  assert.equal(by.Paul.return_refund_cents, 6000);
  assert.equal(by.Paul.total_cents, 9000);
  assert.equal(by.Steve.return_label_cents, 5000);
  assert.equal(by.Steve.return_refund_cents, 10000);
  assert.equal(rows.reduce((n, row) => n + row.total_cents, 0), 30000);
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
  const gross = 5000;
  const net = Math.max(0, gross - (paul?.return_label_cents || 0));
  assert.equal(paul?.return_label_cents, 300);
  assert.equal(paul?.return_refund_cents, 3000);
  assert.equal(net, 4700);
  assert.equal(splitReturnLabelCents(1000, { paul: 30, jacob: 10, brooke: 10 }).steve, 500);
});

test('Steve owner share is 70% of Paul\'s base before Dec 2026, else 50% residual', () => {
  const paul = 126727;
  const nov = steveOwnerShareForPeriod('2026-11-01', paul, paul + 43195, { paul: 30, jacob: 10, brooke: 10 });
  assert.equal(nov.rate_pct, 70);
  assert.equal(nov.cents, Math.round(paul * 70 / 30));
  assert.ok(nov.cents > 37157);

  const dec = steveOwnerShareForPeriod('2026-12-01', paul, 169922, { paul: 30, jacob: 10, brooke: 10 });
  assert.equal(dec.rate_pct, 50);
  assert.equal(dec.cents, 169922);
});
