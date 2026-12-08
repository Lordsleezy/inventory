import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateDays,
  avgProfitPerSale,
  commissionWhatIf,
  findDip,
  matchesScope,
  openHoursInRange,
  periodWindow,
  pctChange,
  profitPerOpenHour,
  sellThroughPct,
  trajectoryNext30,
} from './insightsMath.ts';

const hours = {
  '0': ['10:00', '18:00'] as [string, string],
  '1': null,
  '2': null,
  '3': ['11:00', '18:30'] as [string, string],
  '4': ['11:00', '18:30'] as [string, string],
  '5': ['11:00', '18:30'] as [string, string],
  '6': ['11:00', '18:30'] as [string, string],
};

test('scope filters store vs online channels', () => {
  assert.equal(matchesScope('pos', 'store'), !!1);
  assert.equal(matchesScope('ebay', 'store'), !!0);
  assert.equal(matchesScope('ebay', 'online'), !!1);
  assert.equal(matchesScope('floor', 'both'), !!1);
});

test('period windows use inclusive store calendar days', () => {
  const day = periodWindow('day', '2026-12-08');
  assert.deepEqual(day, {
    start: '2026-12-08',
    endExclusive: '2026-12-09',
    priorStart: '2026-12-07',
  });
  const week = periodWindow('week', '2026-12-08');
  assert.equal(week.start, '2026-12-02');
  assert.equal(week.endExclusive, '2026-12-09');
  const month = periodWindow('month', '2026-12-08');
  assert.equal(month.start, '2026-12-01');
  assert.equal(month.priorStart, '2026-11-01');
});

test('open hours count only days the store is open', () => {
  // Wed Dec 3 – Tue Dec 9 2026: Wed–Sat open (4×7.5h) + Sun open (8h) = 38h
  const hrs = openHoursInRange(hours, '2026-12-03', '2026-12-10');
  assert.equal(hrs, 38);
});

test('aggregates KPIs and channel mix for a scope', () => {
  const rows = [
    { period_start: '2026-12-01', channel: 'pos', sales_cents: 10000, profit_cents: 4000, units_sold: 2, ship_cost_cents: 0 },
    { period_start: '2026-12-01', channel: 'ebay', sales_cents: 20000, profit_cents: 8000, units_sold: 1, ship_cost_cents: 1200 },
    { period_start: '2026-12-02', channel: 'ebay', sales_cents: 5000, profit_cents: 1000, units_sold: 1, ship_cost_cents: 500 },
  ];
  const both = aggregateDays(rows, 'both', '2026-12-01', '2026-12-03');
  assert.equal(both.profit, 13000);
  assert.equal(both.units, 4);
  assert.equal(both.ship, 1700);
  assert.equal(both.storeProfit, 4000);
  assert.equal(both.onlineProfit, 9000);
  assert.equal(avgProfitPerSale(both.profit, both.units), 3250);
  assert.equal(pctChange(13000, 10000), 30);

  const online = aggregateDays(rows, 'online', '2026-12-01', '2026-12-03');
  assert.equal(online.profit, 9000);
  assert.equal(online.byChannel.get('ebay')?.ship, 1700);
});

test('profit per open hour is null when closed', () => {
  assert.equal(profitPerOpenHour(10000, 0), null);
  assert.equal(profitPerOpenHour(10000, 10), 1000);
});

test('dip finder flags a soft day under 70% of trailing average', () => {
  const series = [
    { label: '2026-12-01', profit: 1000 },
    { label: '2026-12-02', profit: 1000 },
    { label: '2026-12-03', profit: 1000 },
    { label: '2026-12-04', profit: 200 },
  ];
  const dip = findDip(series);
  assert.ok(dip);
  assert.equal(dip?.label, '2026-12-04');
  assert.ok((dip?.vsAvgPct || 0) < 70);
});

test('commission what-if splits by scope mix and rates', () => {
  const out = commissionWhatIf({
    dailyProfitCents: 80000,
    daysInMonth: 30,
    scope: 'both',
    mixStorePct: 0.25,
    rates: {
      paulOnlinePct: 30,
      jacobOnlinePct: 10,
      brookeOnlinePct: 10,
      paulStorePct: 10,
      jacobStorePct: 20,
      brookeStorePct: 0,
    },
  });
  assert.equal(out.monthProfitCents, 2_400_000);
  assert.equal(out.storeMonthCents, 600_000);
  assert.equal(out.onlineMonthCents, 1_800_000);
  assert.equal(out.jacobCents, 120_000 + 180_000);
  assert.equal(out.brookeCents, 180_000);
  assert.equal(out.paulCents, 60_000 + 540_000);
  assert.equal(out.jacobCents + out.brookeCents + out.paulCents + out.ownerCents, out.monthProfitCents);
});

test('sell-through and trajectory helpers', () => {
  assert.equal(sellThroughPct({
    category: 'Tools',
    sold_units: 3,
    stock_units: 1,
    revenue_cents: 0,
    profit_cents: 0,
    avg_days_to_sell: null,
  }), 75);
  const traj = trajectoryNext30([{ profit: 1000 }, { profit: 1000 }]);
  assert.equal(traj.midpoint, 30000);
});
