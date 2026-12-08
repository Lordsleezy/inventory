import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  aggregateDays,
  avgProfitPerSale,
  commissionWhatIf,
  daysLeftInMonth,
  findDip,
  openHoursInRange,
  periodWindow,
  pctChange,
  profitPerOpenHour,
  rankCategories,
  sellThroughPct,
  todayIso,
  trajectoryNext30,
  type CategoryRow,
  type CommissionRates,
  type DayRow,
  type PulsePeriod,
  type Scope,
  type StoreHours,
} from './insightsMath.ts';
import type { Rule } from './payouts.ts';

type Census = { year: number; quarter: number; not_adjusted_millions: number; fetched_at: string };
type Manifest = { id: string; name: string; item_count: number; revenue_cents: number; profit_cents: number };
type Insights = {
  first_sale_on: string | null;
  periods: DayRow[];
  categories: CategoryRow[];
  aging: { days_30: number; days_60: number; days_90_plus: number };
};
type Props = { client: SupabaseClient; money: (cents: number) => string };

const SCOPES: { id: Scope; label: string }[] = [
  { id: 'both', label: 'Both' },
  { id: 'store', label: 'Store' },
  { id: 'online', label: 'Online' },
];
const PERIODS: { id: PulsePeriod; label: string }[] = [
  { id: 'day', label: 'Today' },
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
];

function seasonality(rows: Census[]) {
  const years = new Map<number, Record<number, number>>();
  for (const row of rows) years.set(row.year, { ...years.get(row.year), [row.quarter]: Number(row.not_adjusted_millions) });
  const full = [...years.entries()].filter(([, q]) => [1, 2, 3, 4].every((n) => q[n] > 0))
    .sort((a, b) => b[0] - a[0]).slice(0, 5);
  if (!full.length) return [1, 1, 1, 1];
  return [1, 2, 3, 4].map((q) => full.reduce((sum, [, year]) =>
    sum + year[q] / ((year[1] + year[2] + year[3] + year[4]) / 4), 0) / full.length);
}

function shortDay(iso: string) {
  const d = new Date(`${iso}T12:00:00`);
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' });
}

function weekdayLabel(iso: string) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short' });
}

function TrendChart({
  series,
  dip,
  money,
}: {
  series: { label: string; profit: number }[];
  dip: { label: string; vsAvgPct: number } | null;
  money: Props['money'];
}) {
  const max = Math.max(1, ...series.map((row) => row.profit));
  const w = 420;
  const h = 170;
  const padL = 52;
  const padR = 12;
  const padT = 18;
  const padB = 28;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;
  const x = (i: number) => padL + (series.length <= 1 ? innerW / 2 : (i / (series.length - 1)) * innerW);
  const y = (n: number) => padT + innerH - (Math.max(0, n) / max) * innerH;
  const points = series.map((row, i) => `${x(i)},${y(row.profit)}`).join(' ');
  const dipIndex = dip ? series.findIndex((row) => row.label === dip.label) : -1;
  return (
    <div className="insights-chart-scroll">
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Profit trend">
        <line x1={padL} y1={y(0)} x2={w - padR} y2={y(0)} stroke="currentColor" opacity=".25" />
        <polyline points={points} fill="none" stroke="#0a84ff" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
        {series.map((row, i) => (
          <g key={row.label}>
            <circle cx={x(i)} cy={y(row.profit)} r={i === dipIndex ? 5 : 3.5} fill={i === dipIndex ? '#b54708' : '#0a84ff'} />
            {(i === 0 || i === series.length - 1 || i === dipIndex) && (
              <text x={x(i)} y={h - 8} textAnchor="middle" fill="currentColor" fontSize="10">{shortDay(row.label)}</text>
            )}
            <title>{shortDay(row.label)}: {money(row.profit)}</title>
          </g>
        ))}
        {dipIndex >= 0 && dip && (
          <text x={x(dipIndex)} y={Math.max(14, y(series[dipIndex].profit) - 10)} textAnchor="middle" fill="#b54708" fontSize="10" fontWeight="700">
            Soft · {dip.vsAvgPct}%
          </text>
        )}
        <text x={padL - 6} y={padT + 4} textAnchor="end" fill="currentColor" fontSize="10">{money(max)}</text>
        <text x={padL - 6} y={y(0) + 3} textAnchor="end" fill="currentColor" fontSize="10">$0</text>
      </svg>
    </div>
  );
}

function BarChart({
  series,
  money,
  labelFn,
}: {
  series: { label: string; profit: number }[];
  money: Props['money'];
  labelFn: (iso: string) => string;
}) {
  const max = Math.max(1, ...series.map((row) => row.profit));
  return (
    <div className="insights-day-bars" role="img" aria-label="Profit by day">
      {series.map((row) => (
        <div className="insights-day-bar" key={row.label}>
          <div className="insights-day-bar-fill" style={{ height: `${Math.max(4, (row.profit / max) * 100)}%` }} title={money(row.profit)} />
          <span>{labelFn(row.label)}</span>
        </div>
      ))}
    </div>
  );
}

function ForecastChart({ values, money }: { values: { label: string; midpoint: number; low: number; high: number }[]; money: Props['money'] }) {
  const max = Math.max(1, ...values.map((value) => value.high));
  const x = (i: number) => 48 + i * (288 / Math.max(1, values.length - 1));
  const y = (n: number) => 148 - n / max * 116;
  const band = values.map((value, i) => `${x(i)},${y(value.high)}`).join(' ') + ' ' +
    values.map((_, i) => `${x(values.length - i - 1)},${y(values[values.length - i - 1].low)}`).join(' ');
  return <div className="insights-chart-scroll"><svg viewBox="0 0 380 185" role="img" aria-label="Forecast with low and high confidence band">
    <line x1="48" y1="148" x2="342" y2="148" stroke="currentColor" opacity=".35" />
    <polygon points={band} fill="#0a84ff" opacity=".18" />
    <polyline points={values.map((value, i) => `${x(i)},${y(value.midpoint)}`).join(' ')} fill="none" stroke="#0a84ff" strokeWidth="3" />
    {values.map((value, i) => <g key={value.label}>
      <circle cx={x(i)} cy={y(value.midpoint)} r="4" fill="#0a84ff" />
      <text x={x(i)} y="168" textAnchor="middle" fill="currentColor" fontSize="11">{value.label}</text>
      <title>{value.label}: {money(value.midpoint)} · range {money(value.low)}–{money(value.high)}</title>
    </g>)}
    <text x="42" y="36" textAnchor="end" fill="currentColor" fontSize="10">{money(max)}</text>
    <text x="42" y="150" textAnchor="end" fill="currentColor" fontSize="10">$0</text>
  </svg></div>;
}

function settingNumber(raw: unknown, fallback = 0) {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'string') return Number(raw) || fallback;
  if (raw && typeof raw === 'object' && '#' in (raw as object)) return Number((raw as { '#': unknown })['#']) || fallback;
  return fallback;
}

export function InsightsPage({ client, money }: Props) {
  const [scope, setScope] = useState<Scope>('both');
  const [period, setPeriod] = useState<PulsePeriod>('month');
  const [data, setData] = useState<Insights | null>(null);
  const [census, setCensus] = useState<Census[]>([]);
  const [manifests, setManifests] = useState<Manifest[]>([]);
  const [hours, setHours] = useState<StoreHours | null>(null);
  const [rates, setRates] = useState<CommissionRates>({
    paulOnlinePct: 30,
    jacobOnlinePct: 10,
    brookeOnlinePct: 10,
    paulStorePct: 10,
    jacobStorePct: 20,
    brookeStorePct: 0,
  });
  const [names, setNames] = useState({ paul: 'Paul', jacob: 'Jacob', brooke: 'Brooke' });
  const [dailyTarget, setDailyTarget] = useState('800');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const [insights, censusResult, manifestResult, settingsResult, cfgResult, peopleResult, rulesResult, slotsResult] = await Promise.all([
      client.rpc('portal_insights', { p_period: 'day' }),
      client.from('census_ecommerce_quarters').select('year,quarter,not_adjusted_millions,fetched_at')
        .order('year', { ascending: !!0 }).order('quarter', { ascending: !!0 }).limit(24),
      client.rpc('portal_manifest_list'),
      client.from('store_settings').select('key,value').in('key', [
        'store_hours', 'online_payout_pct', 'online_jacob_pct', 'online_brooke_pct',
      ]),
      client.rpc('portal_payout_config'),
      client.rpc('portal_people'),
      client.from('portal_payout_rules').select('employee_id,method,rate'),
      client.from('store_payout_people').select('slot,employee_id'),
    ]);
    if (insights.error) throw insights.error;
    if (censusResult.error) throw censusResult.error;
    if (manifestResult.error) throw manifestResult.error;
    setData(insights.data as Insights);
    setCensus((censusResult.data || []) as Census[]);
    setManifests((manifestResult.data || []) as Manifest[]);

    const settings = new Map<string, unknown>();
    for (const row of (settingsResult.data || []) as { key: string; value: unknown }[]) {
      settings.set(row.key, row.value);
    }
    setHours((settings.get('store_hours') || null) as StoreHours | null);

    const cfg = (cfgResult.data || {}) as {
      online_payout_pct?: number;
      online_jacob_pct?: number;
      online_brooke_pct?: number;
    };
    const slots = new Map<string, string>();
    for (const row of (slotsResult.data || []) as { slot: string; employee_id: string }[]) {
      slots.set(String(row.slot).toLowerCase(), row.employee_id);
    }
    const rules = (rulesResult.data || []) as Rule[];
    const rateFor = (id: string | undefined) => {
      if (!id) return 0;
      const rule = rules.find((r) => r.employee_id === id && r.method === 'percent_profit');
      return Number(rule?.rate) || 0;
    };
    setRates({
      paulOnlinePct: settingNumber(cfg.online_payout_pct ?? settings.get('online_payout_pct'), 30),
      jacobOnlinePct: settingNumber(cfg.online_jacob_pct ?? settings.get('online_jacob_pct'), 0),
      brookeOnlinePct: settingNumber(cfg.online_brooke_pct ?? settings.get('online_brooke_pct'), 0),
      paulStorePct: rateFor(slots.get('paul')),
      jacobStorePct: rateFor(slots.get('jacob')),
      brookeStorePct: rateFor(slots.get('brooke')),
    });
    const people = new Map<string, string>();
    for (const person of (peopleResult.data || []) as { user_id: string; display_name?: string }[]) {
      if (person.user_id) people.set(person.user_id, person.display_name || 'Team');
    }
    setNames({
      paul: people.get(slots.get('paul') || '') || 'Paul',
      jacob: people.get(slots.get('jacob') || '') || 'Jacob',
      brooke: people.get(slots.get('brooke') || '') || 'Brooke',
    });
  }, [client]);

  useEffect(() => { void load().catch((e) => setError(String(e.message || e))); }, [load]);

  const today = todayIso();
  const window = periodWindow(period, today);
  const pulse = useMemo(
    () => aggregateDays(data?.periods || [], scope, window.start, window.endExclusive),
    [data, scope, window.start, window.endExclusive],
  );
  const priorEnd = window.start;
  const prior = useMemo(
    () => aggregateDays(data?.periods || [], scope, window.priorStart, priorEnd),
    [data, scope, window.priorStart, priorEnd],
  );
  const openHrs = openHoursInRange(hours, window.start, window.endExclusive);
  const perHour = profitPerOpenHour(pulse.profit, openHrs);
  const avgSale = avgProfitPerSale(pulse.profit, pulse.units);
  const change = pctChange(pulse.profit, prior.profit);
  const dip = findDip(pulse.series);
  const best = rankCategories(data?.categories || [], 'profit').slice(0, 5);
  const worst = [...rankCategories(data?.categories || [], 'profit')].reverse()
    .filter((row) => row.sold_units > 0 || row.stock_units > 0)
    .slice(0, 5);
  const channelMix = [...pulse.byChannel.entries()]
    .map(([channel, row]) => ({ channel, ...row }))
    .sort((a, b) => b.profit - a.profit);
  const mixStorePct = pulse.profit > 0 ? pulse.storeProfit / pulse.profit : 0.5;
  const dailyCents = Math.round((Number(dailyTarget) || 0) * 100);
  const whatIf = commissionWhatIf({
    dailyProfitCents: dailyCents,
    daysInMonth: daysLeftInMonth(today),
    scope,
    mixStorePct,
    rates,
  });
  const traj = trajectoryNext30(pulse.series);

  const first = data?.first_sale_on ? new Date(data.first_sale_on + 'T00:00:00').getTime() : Date.now();
  const historyDays = Math.max(0, (Date.now() - first) / 86400000);
  const factors = seasonality(census);
  const now = new Date();
  const quarterNow = Math.floor(now.getMonth() / 3);
  const quarterSales = pulse.sales;
  const elapsed = Math.max(1, Number(today.slice(8)) || 1);
  const daily = quarterSales > 0 ? quarterSales / elapsed : pulse.series.reduce((n, row) => n + row.sales, 0) / Math.max(1, pulse.series.length);
  const width = Math.max(0.25, Math.min(0.8, 1.1 / Math.sqrt(Math.max(1, historyDays / 30))));
  const forecast = [1, 2, 3, 4].map((step) => {
    const q = (quarterNow + step) % 4;
    const year = now.getFullYear() + Math.floor((quarterNow + step) / 4);
    const seasonal = factors[q] / (factors[quarterNow] || 1);
    const midpoint = Math.max(0, Math.round(daily * 91 * seasonal));
    const band = Math.min(0.9, width + (step - 1) * 0.08);
    return {
      label: `Q${q + 1} ’${String(year).slice(-2)}`,
      midpoint,
      low: Math.round(midpoint * (1 - band)),
      high: Math.round(midpoint * (1 + band)),
    };
  });

  const profitLabel = scope === 'store' ? 'Store profit' : scope === 'online' ? 'Online profit' : 'Profit';
  const maxChannel = Math.max(1, ...channelMix.map((row) => row.profit));

  return (
    <div className="insights-page">
      <header>
        <div>
          <div className="eyebrow">YOUR STORE DATA</div>
          <h1>Insights</h1>
          <p>Pulse, what sells, trajectory, and commission what-ifs.</p>
        </div>
      </header>
      {error && <div className="alert" role="alert">{error}</div>}

      <div className="insights-toggles" role="group" aria-label="Channel scope">
        {SCOPES.map((item) => (
          <button
            key={item.id}
            type="button"
            className={scope === item.id ? 'active' : undefined}
            aria-pressed={scope === item.id ? !!1 : !!0}
            onClick={() => setScope(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="insights-toggles insights-toggles-secondary" role="group" aria-label="Period">
        {PERIODS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={period === item.id ? 'active' : undefined}
            aria-pressed={period === item.id ? !!1 : !!0}
            onClick={() => setPeriod(item.id)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {!data ? <p>Loading…</p> : <>
        <section className="insights-kpi-grid" aria-label="Pulse">
          <div className="insights-kpi">
            <span>{profitLabel}</span>
            <strong>{money(pulse.profit)}</strong>
            <small className={change >= 0 ? 'up' : 'down'}>{change >= 0 ? '+' : ''}{change}% vs prior</small>
          </div>
          <div className="insights-kpi">
            <span>Avg profit / sale</span>
            <strong>{money(avgSale)}</strong>
            <small>{pulse.units} sold</small>
          </div>
          <div className="insights-kpi">
            <span>{scope === 'online' ? 'Ship cost drag' : 'Profit / open-hr'}</span>
            <strong>
              {scope === 'online'
                ? money(-pulse.ship)
                : perHour == null ? '—' : money(perHour)}
            </strong>
            <small>
              {scope === 'online'
                ? 'Labels bought this period'
                : openHrs > 0 ? `${openHrs.toFixed(0)} open hours` : 'No open hours in range'}
            </small>
          </div>
          <div className="insights-kpi">
            <span>{scope === 'store' ? 'Tickets' : 'Sales'}</span>
            <strong>{pulse.units}</strong>
            <small>Revenue {money(pulse.sales)}</small>
          </div>
        </section>

        <div className="insights-main-grid">
          <section className="panel">
            <div className="section-head">
              <h2>Profit trend</h2>
              {dip && <span className="insights-pill warn">Dip {shortDay(dip.label)}</span>}
            </div>
            {pulse.series.length === 0
              ? <p className="empty">No sales in this view.</p>
              : period === 'week' && scope === 'store'
                ? <BarChart series={pulse.series} money={money} labelFn={weekdayLabel} />
                : <TrendChart series={pulse.series} dip={dip} money={money} />}
            {scope === 'store' && (
              <p className="hint">Using store open hours, not a punch clock.</p>
            )}
          </section>

          <section className="panel">
            <h2>{scope === 'online' ? 'Channel mix' : 'Best sellers'}</h2>
            {scope === 'online' ? (
              channelMix.length === 0 ? <p className="empty">No online sales in this view.</p> : (
                <div className="insights-channel-mix">
                  {channelMix.map((row) => (
                    <div key={row.channel}>
                      <div className="insights-channel-head">
                        <strong>{row.channel}</strong>
                        <span>{money(row.profit)}</span>
                      </div>
                      <div className="insights-bar-track">
                        <i style={{ width: `${Math.max(2, row.profit / maxChannel * 100)}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )
            ) : (
              best.length === 0 ? <p className="empty">No category sales yet.</p> : (
                <div className="insights-rank-list">
                  {best.map((row) => (
                    <div key={row.category}>
                      <strong>{row.category}</strong>
                      <span>{money(row.profit_cents)} · {row.sold_units} sold · {sellThroughPct(row)}% thru</span>
                    </div>
                  ))}
                </div>
              )
            )}
          </section>
        </div>

        {scope === 'store' && (
          <section className="panel">
            <h2>Worst movers</h2>
            <div className="insights-rank-list">
              {worst.map((row) => (
                <div key={row.category}>
                  <strong>{row.category}</strong>
                  <span>{money(row.profit_cents)} · {sellThroughPct(row)}% sell-through · {row.stock_units} in stock</span>
                </div>
              ))}
            </div>
          </section>
        )}

        {scope === 'online' && (
          <section className="panel">
            <div className="section-head">
              <h2>Trajectory · next 30 days</h2>
              <span className="insights-pill">14-day pace</span>
            </div>
            <div className="insights-trajectory">
              <div><span>Mid</span><strong>{money(traj.midpoint)}</strong></div>
              <div><span>Low</span><strong>{money(traj.low)}</strong></div>
              <div><span>High</span><strong>{money(traj.high)}</strong></div>
            </div>
            <p className="hint">If the last two weeks keep going — not a promise, a pace line.</p>
          </section>
        )}

        <section className="panel insights-whatif">
          <h2>Commission what-if</h2>
          <p className="hint">If we clear this much profit a day for the rest of the month ({daysLeftInMonth(today)} days left).</p>
          <label className="insights-whatif-input">
            Daily profit $
            <input
              inputMode="decimal"
              value={dailyTarget}
              onChange={(e) => setDailyTarget(e.target.value.replace(/[^\d.]/g, ''))}
              aria-label="Daily profit dollars"
            />
          </label>
          <div className="insights-whatif-grid">
            <div><span>{names.jacob}</span><strong>{money(whatIf.jacobCents)}</strong></div>
            <div><span>{names.brooke}</span><strong>{money(whatIf.brookeCents)}</strong></div>
            <div><span>{names.paul}</span><strong>{money(whatIf.paulCents)}</strong></div>
            <div><span>Owner rest</span><strong>{money(whatIf.ownerCents)}</strong></div>
          </div>
          <p className="hint">
            Month profit {money(whatIf.monthProfitCents)}
            {scope === 'both' ? ` · mix ${Math.round(mixStorePct * 100)}% store / ${Math.round((1 - mixStorePct) * 100)}% online from this period` : ''}
            . Uses current payout rates.
          </p>
        </section>

        <div className="insights-main-grid">
          <section className="panel">
            <h2>Aging inventory</h2>
            <div className="insights-aging">
              <div><strong>{data.aging.days_30 || 0}</strong><span>30–59 days</span></div>
              <div><strong>{data.aging.days_60 || 0}</strong><span>60–89 days</span></div>
              <div><strong>{data.aging.days_90_plus || 0}</strong><span>90+ days</span></div>
            </div>
          </section>
          <section className="panel">
            <h2>Manifest ROI</h2>
            {manifests.length === 0 ? <p className="empty">Tag units to manifests to see their returns.</p>
              : <div className="insights-rank-list">{manifests.slice(0, 6).map((row) => (
                <div key={row.id}>
                  <strong>{row.name}</strong>
                  <span>{row.item_count} manifested · Profit {money(row.profit_cents)}</span>
                </div>
              ))}</div>}
          </section>
        </div>

        {scope === 'both' && (
          <section className="panel">
            <h2>Next four quarters</h2>
            <p className="hint">{historyDays < 90 ? 'Low confidence · less than one quarter of store history.' : 'Trend projection from store sales.'}
              {' '}Seasonality uses cached U.S. Census quarterly e-commerce sales{census.length ? `; last refreshed ${census[0].fetched_at.slice(0, 10)}.` : ' when available.'}</p>
            {daily > 0 ? <>
              <ForecastChart values={forecast} money={money} />
              <div className="insights-forecast-list">{forecast.map((point) => <div key={point.label}><strong>{point.label}</strong>
                <span>{money(point.midpoint)} · range {money(point.low)}–{money(point.high)}</span></div>)}</div>
            </> : <p className="empty">More sales history is needed to show a projection.</p>}
          </section>
        )}
      </>}
    </div>
  );
}
