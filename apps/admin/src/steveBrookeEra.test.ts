import assert from 'node:assert/strict';
import {
  addPayoutDays,
  BROOKE_COMMISSION_START_DAY,
  filterPayoutEntriesByDay,
  payout,
  payoutMonthEnd,
  payoutMonthStart,
  remainingProfit,
  saleInBrookeCommissionEra,
  steveBrookeEraEarned,
  steveMainCounterFromDay,
  steveRemainderRateLabel,
  steveTrackingWeekEnd,
  steveTrackingWeekStart,
  type OnlineCfg,
  type Rule,
  type TicketLike,
} from './payouts.ts';

{
  assert.equal(BROOKE_COMMISSION_START_DAY, '2026-12-04');
  assert.equal(saleInBrookeCommissionEra({ at: '2026-12-03T20:00:00Z' }), !!0); // pragma: allowlist secret
  assert.equal(saleInBrookeCommissionEra({ at: '2026-12-04T20:00:00-08:00' }), !!1); // pragma: allowlist secret
  assert.equal(
    saleInBrookeCommissionEra({ at: '2026-12-01T20:00:00Z', frozenOnline: { brookePct: 10 } }),
    !!1, // pragma: allowlist secret
  );
}

{
  // Thursday Dec 10 2026 → week starts Saturday Dec 5.
  assert.equal(steveTrackingWeekStart('2026-12-10'), '2026-12-05');
  assert.equal(steveTrackingWeekEnd('2026-12-05'), '2026-12-11');
  // Saturday itself.
  assert.equal(steveTrackingWeekStart('2026-12-05'), '2026-12-05');
  // Friday before that Saturday → previous week Sat Nov 28.
  assert.equal(steveTrackingWeekStart('2026-12-04'), '2026-11-28');
}

{
  const rules: Rule[] = [
    { employee_id: 'paul', method: 'percent_profit', rate: 20 },
    { employee_id: 'jacob', method: 'percent_profit', rate: 20 },
    { employee_id: 'brooke', method: 'percent_profit', rate: 10 },
  ];
  const cfg: OnlineCfg = {
    channels: ['ebay'],
    pct: 30,
    jacobPct: 10,
    brookePct: 10,
    employeeId: 'paul',
    slots: { paul: 'paul', jacob: 'jacob', brooke: 'brooke' },
  };
  assert.equal(steveRemainderRateLabel(rules, cfg), '50% in store · 50% online');
}

{
  // When the store absorbs fees, Steve's remainder must use the same base as Paul
  // (50% vs 30%), not fee-adjusted report profit that squeezes Steve toward Paul.
  const rules: Rule[] = [
    { employee_id: 'paul', method: 'percent_profit', rate: 0 },
    { employee_id: 'jacob', method: 'percent_profit', rate: 0 },
    { employee_id: 'brooke', method: 'percent_profit', rate: 0 },
    { employee_id: 'steve', method: 'percent_profit', rate: 0 },
  ];
  const cfg: OnlineCfg = {
    channels: ['ebay'],
    pct: 30,
    jacobPct: 10,
    brookePct: 10,
    employeeId: 'paul',
    slots: { paul: 'paul', jacob: 'jacob', brooke: 'brooke' },
    absorbFees: !!1, // pragma: allowlist secret
  };
  const ticket: TicketLike = {
    subtotal: 4000,
    cost: 900,
    channel: 'ebay',
    feeCents: 587,
    shipCostCents: 722,
    shippingCents: 0,
    absorbFees: !!1, // pragma: allowlist secret
  };
  const paul = payout(ticket, rules[0], cfg);
  const steve = remainingProfit(ticket, rules, cfg);
  assert.equal(paul, 713); // 30% of 2378 (fees absorbed)
  assert.equal(steve, 1189); // 50% of same base — ~20pp above Paul, not squeezed to ~602
  assert.ok((steve || 0) > (paul || 0));
}

{
  const sales = [
    { at: '2026-12-03T18:00:00Z', channel: 'ebay', key: 'old', lines: [{ sku: '1' }] },
    { at: '2026-12-05T18:00:00Z', channel: 'ebay', key: 'a', lines: [{ sku: '2' }], frozenOnline: { brookePct: 10 } },
    { at: '2026-12-06T18:00:00Z', channel: 'floor', key: 'b', lines: [{ sku: '3' }] },
    { at: '2026-12-07T18:00:00Z', channel: 'ebay', key: 'c', lines: [{ sku: '4' }] },
  ];
  const amounts: Record<string, number | null> = { a: 5000, b: 2500, c: null };
  const summary = steveBrookeEraEarned(sales, (sale) => (sale.key in amounts ? amounts[sale.key]! : 0));
  assert.equal(summary.pending, 1);
  // Known sales still count; the null-cost row is only in pending (same as staff owed).
  assert.equal(summary.earnedCents, 7500);
  assert.equal(summary.entries.length, 3);
  // Default (weekly owed) still skips pre-Brooke sales.
  assert.equal(summary.entries.some((e) => e.ticketKey === 'old'), !!0); // pragma: allowlist secret

  const week = steveBrookeEraEarned(
    sales,
    (sale) => (sale.key in amounts ? amounts[sale.key]! : 0),
    { fromDay: '2026-12-06', toDayInclusive: '2026-12-06' },
  );
  assert.equal(week.entries.length, 1);
  assert.equal(week.earnedCents, 2500);

  // Payouts → All time includes every sale (pre-Brooke too). No expenses.
  const allTime = steveBrookeEraEarned(
    sales,
    (sale) => (sale.key in amounts ? amounts[sale.key]! : 0),
    { allTime: true },
  );
  assert.equal(allTime.entries.length, 4);
  assert.equal(allTime.earnedCents, 7500);
  assert.equal(allTime.pending, 1);
  assert.ok(allTime.entries.some((e) => e.ticketKey === 'old'));
}

{
  assert.equal(addPayoutDays('2026-12-11', 1), '2026-12-12');
  const weekStart = '2026-12-05';
  // Still owing → stay on Saturday week.
  assert.equal(
    steveMainCounterFromDay({
      weekStart,
      jacobId: 'jacob',
      brookeId: 'brooke',
      jacobCommissionOwed: 0,
      brookeCommissionOwed: 1200,
      payments: [
        { employee_id: 'jacob', paid_at: '2026-12-11T18:00:00-08:00' },
        { employee_id: 'brooke', paid_at: '2026-12-11T18:05:00-08:00' },
      ],
    }),
    weekStart,
  );
  // Both paid down → main counter starts the day after the later payment day.
  assert.equal(
    steveMainCounterFromDay({
      weekStart,
      jacobId: 'jacob',
      brookeId: 'brooke',
      jacobCommissionOwed: 0,
      brookeCommissionOwed: 0,
      payments: [
        { employee_id: 'jacob', paid_at: '2026-12-11T18:00:00-08:00' },
        { employee_id: 'brooke', paid_at: '2026-12-11T18:05:00-08:00' },
      ],
    }),
    '2026-12-12',
  );
  // Paid earlier in the week → still within week, after that day.
  assert.equal(
    steveMainCounterFromDay({
      weekStart,
      jacobId: 'jacob',
      brookeId: 'brooke',
      jacobCommissionOwed: 0,
      brookeCommissionOwed: 0,
      payments: [
        { employee_id: 'jacob', paid_at: '2026-12-08T12:00:00-08:00' },
        { employee_id: 'brooke', paid_at: '2026-12-07T12:00:00-08:00' },
      ],
    }),
    '2026-12-09',
  );
}

{
  const filtered = filterPayoutEntriesByDay(
    [
      { at: '2026-12-05T12:00:00-08:00', n: 1 },
      { at: '2026-12-10T12:00:00-08:00', n: 2 },
      { at: '2026-11-01T12:00:00-08:00', n: 3 },
    ],
    '2026-12-05',
    '2026-12-11',
  );
  assert.deepEqual(filtered.map((e) => e.n), [1, 2]);
}

{
  assert.equal(payoutMonthStart('2026-12-10'), '2026-12-01');
  assert.equal(payoutMonthEnd('2026-12-10'), '2026-12-31');
  assert.equal(payoutMonthEnd('2026-02-03'), '2026-02-28');
}

{
  const rows = [
    { at: '2025-01-15T12:00:00-08:00', n: 1 },
    { at: '2026-12-10T12:00:00-08:00', n: 2 },
  ];
  assert.deepEqual(filterPayoutEntriesByDay(rows, null, null).map((e) => e.n), [1, 2]);
  assert.deepEqual(filterPayoutEntriesByDay(rows, null, '2025-12-31').map((e) => e.n), [1]);
}

console.log('steveBrookeEra.test.ts: ok');
