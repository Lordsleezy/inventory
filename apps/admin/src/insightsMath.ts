/** Pure Insights helpers — KPIs, scope filters, open-hour pace, commission what-if. */

export type Scope = 'both' | 'store' | 'online';
export type PulsePeriod = 'day' | 'week' | 'month';

export type DayRow = {
  period_start: string;
  channel: string;
  sales_cents: number;
  profit_cents: number;
  units_sold: number;
  ship_cost_cents?: number;
};

export type CategoryRow = {
  category: string;
  sold_units: number;
  stock_units: number;
  revenue_cents: number;
  profit_cents: number;
  avg_days_to_sell: number | null;
};

export type StoreHours = Record<string, [string, string] | null | undefined>;

export type CommissionRates = {
  /** Paul / owner online % of commission profit. */
  paulOnlinePct: number;
  jacobOnlinePct: number;
  brookeOnlinePct: number;
  /** In-store percent-of-profit rates. */
  paulStorePct: number;
  jacobStorePct: number;
  brookeStorePct: number;
};

const STORE_CHANNELS = new Set(['floor', 'store', 'pos']);

export function isStoreChannel(channel: string) {
  return STORE_CHANNELS.has(String(channel || '').toLowerCase());
}

export function matchesScope(channel: string, scope: Scope) {
  const store = isStoreChannel(channel);
  if (scope === 'both') return !!1;
  if (scope === 'store') return store;
  return !store;
}

export function parseHm(value: string) {
  const [h, m] = String(value || '0:0').split(':').map((n) => Number(n) || 0);
  return h * 60 + m;
}

/** Open minutes for one weekday key "0"…"6" (Sun–Sat). */
export function openMinutesForWeekday(hours: StoreHours | null | undefined, weekday: number) {
  const slot = hours?.[String(weekday)];
  if (!slot || !Array.isArray(slot) || slot.length < 2 || !slot[0] || !slot[1]) return 0;
  return Math.max(0, parseHm(slot[1]) - parseHm(slot[0]));
}

/** Total open hours across each calendar day in [start, endExclusive). */
export function openHoursInRange(
  hours: StoreHours | null | undefined,
  startIso: string,
  endExclusiveIso: string,
) {
  const start = new Date(`${startIso}T12:00:00`);
  const end = new Date(`${endExclusiveIso}T12:00:00`);
  if (!(start.getTime() < end.getTime())) return 0;
  let minutes = 0;
  for (let t = start.getTime(); t < end.getTime(); t += 86400000) {
    minutes += openMinutesForWeekday(hours, new Date(t).getDay());
  }
  return minutes / 60;
}

export function addDaysIso(iso: string, days: number) {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

export function todayIso(now = new Date()) {
  // Wall date in America/Los_Angeles for store reporting.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export function periodWindow(period: PulsePeriod, today = todayIso()): { start: string; endExclusive: string; priorStart: string } {
  if (period === 'day') {
    return { start: today, endExclusive: addDaysIso(today, 1), priorStart: addDaysIso(today, -1) };
  }
  if (period === 'week') {
    const start = addDaysIso(today, -6);
    return { start, endExclusive: addDaysIso(today, 1), priorStart: addDaysIso(start, -7) };
  }
  const d = new Date(`${today}T12:00:00`);
  const start = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  const prior = new Date(d.getFullYear(), d.getMonth() - 1, 1);
  const priorStart = `${prior.getFullYear()}-${String(prior.getMonth() + 1).padStart(2, '0')}-01`;
  return { start, endExclusive: addDaysIso(today, 1), priorStart };
}

export function aggregateDays(rows: DayRow[], scope: Scope, start: string, endExclusive: string) {
  let sales = 0;
  let profit = 0;
  let units = 0;
  let ship = 0;
  const byDay = new Map<string, { sales: number; profit: number; units: number; ship: number }>();
  const byChannel = new Map<string, { sales: number; profit: number; units: number; ship: number }>();
  let storeProfit = 0;
  let onlineProfit = 0;

  for (const row of rows) {
    if (!matchesScope(row.channel, scope)) continue;
    const day = String(row.period_start).slice(0, 10);
    if (day < start || day >= endExclusive) continue;
    const salesCents = Number(row.sales_cents) || 0;
    const profitCents = Number(row.profit_cents) || 0;
    const unitsSold = Number(row.units_sold) || 0;
    const shipCents = Number(row.ship_cost_cents) || 0;
    sales += salesCents;
    profit += profitCents;
    units += unitsSold;
    ship += shipCents;
    if (isStoreChannel(row.channel)) storeProfit += profitCents;
    else onlineProfit += profitCents;

    const cur = byDay.get(day) || { sales: 0, profit: 0, units: 0, ship: 0 };
    cur.sales += salesCents;
    cur.profit += profitCents;
    cur.units += unitsSold;
    cur.ship += shipCents;
    byDay.set(day, cur);

    const ch = String(row.channel || 'other').toLowerCase();
    const chCur = byChannel.get(ch) || { sales: 0, profit: 0, units: 0, ship: 0 };
    chCur.sales += salesCents;
    chCur.profit += profitCents;
    chCur.units += unitsSold;
    chCur.ship += shipCents;
    byChannel.set(ch, chCur);
  }

  const series = [...byDay.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([label, v]) => ({ label, ...v }));

  return { sales, profit, units, ship, storeProfit, onlineProfit, series, byChannel };
}

export function pctChange(current: number, prior: number) {
  if (!prior) return current ? 100 : 0;
  return Math.round(((current - prior) / Math.abs(prior)) * 100);
}

export function avgProfitPerSale(profit: number, units: number) {
  if (!units) return 0;
  return Math.round(profit / units);
}

export function profitPerOpenHour(profit: number, openHours: number) {
  if (!(openHours > 0)) return null;
  return Math.round(profit / openHours);
}

/** Softest day vs trailing average — for dip callouts. */
export function findDip(series: { label: string; profit: number }[], lookback = 7) {
  if (series.length < 3) return null;
  let worst: { label: string; profit: number; vsAvgPct: number } | null = null;
  for (let i = 0; i < series.length; i += 1) {
    const from = Math.max(0, i - lookback);
    const window = series.slice(from, i);
    if (!window.length) continue;
    const avg = window.reduce((n, row) => n + row.profit, 0) / window.length;
    if (!(avg > 0)) continue;
    const vs = Math.round((series[i].profit / avg) * 100);
    if (vs > 70) continue;
    if (!worst || series[i].profit < worst.profit) {
      worst = { label: series[i].label, profit: series[i].profit, vsAvgPct: vs };
    }
  }
  return worst;
}

export function rankCategories(rows: CategoryRow[], by: 'profit' | 'units' = 'profit') {
  const list = [...rows];
  list.sort((a, b) => {
    const av = by === 'profit' ? a.profit_cents : a.sold_units;
    const bv = by === 'profit' ? b.profit_cents : b.sold_units;
    return bv - av;
  });
  return list;
}

export function sellThroughPct(row: CategoryRow) {
  const den = row.sold_units + row.stock_units;
  if (!den) return 0;
  return Math.round((row.sold_units / den) * 100);
}

/**
 * Rough month commission projection from a daily profit target.
 * Splits the day using the current store/online profit mix in scope, then applies rates.
 */
export function commissionWhatIf(opts: {
  dailyProfitCents: number;
  daysInMonth: number;
  scope: Scope;
  mixStorePct: number;
  rates: CommissionRates;
}) {
  const daily = Math.max(0, Math.round(opts.dailyProfitCents));
  const month = daily * Math.max(1, opts.daysInMonth);
  let storeShare = 0.5;
  if (opts.scope === 'store') storeShare = 1;
  else if (opts.scope === 'online') storeShare = 0;
  else storeShare = Math.min(1, Math.max(0, opts.mixStorePct));

  const storeMonth = Math.round(month * storeShare);
  const onlineMonth = month - storeMonth;

  const jacob =
    Math.round(storeMonth * (opts.rates.jacobStorePct / 100)) +
    Math.round(onlineMonth * (opts.rates.jacobOnlinePct / 100));
  const brooke =
    Math.round(storeMonth * (opts.rates.brookeStorePct / 100)) +
    Math.round(onlineMonth * (opts.rates.brookeOnlinePct / 100));
  const paul =
    Math.round(storeMonth * (opts.rates.paulStorePct / 100)) +
    Math.round(onlineMonth * (opts.rates.paulOnlinePct / 100));
  const owner = month - jacob - brooke - paul;

  return {
    monthProfitCents: month,
    storeMonthCents: storeMonth,
    onlineMonthCents: onlineMonth,
    jacobCents: jacob,
    brookeCents: brooke,
    paulCents: paul,
    ownerCents: owner,
  };
}

export function daysLeftInMonth(today = todayIso()) {
  const d = new Date(`${today}T12:00:00`);
  const end = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  return Math.max(1, end - d.getDate() + 1);
}

export function trajectoryNext30(series: { profit: number }[]) {
  const recent = series.slice(-14);
  if (!recent.length) return { midpoint: 0, low: 0, high: 0 };
  const daily = recent.reduce((n, row) => n + row.profit, 0) / recent.length;
  const midpoint = Math.round(daily * 30);
  return {
    midpoint,
    low: Math.round(midpoint * 0.75),
    high: Math.round(midpoint * 1.25),
  };
}
