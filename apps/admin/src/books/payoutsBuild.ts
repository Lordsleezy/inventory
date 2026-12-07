import { isBonusCategory } from '../payouts.ts';
import type { CommissionOverride } from '../payouts.ts';
import { pacificDay, pacificInRange } from './pacificDay.ts';
import { canonicalPersonKey, canonicalPersonLabel, mergeEmployeeIds } from './personMerge.ts';
import { type PersonBalance } from './payoutLedger.ts';
import { cutCommission, frozenTickets, ticketsFromReportSales } from './payoutTickets.ts';
import { buildMoneyMonths, type MoneyOverviewRow, type MoneyMonthSnapshot } from './moneyMonths.ts';
import type {
  BookTotals,
  BooksPayoutContext,
  CommissionPayoutLine,
  MoneyActivityRow,
  PayoutsWorkbook,
  Report,
} from './types.ts';

export { buildMoneyMonths } from './moneyMonths.ts';
export type { MoneyOverviewRow, MoneyMonthSnapshot } from './moneyMonths.ts';

function inMonth(iso: string, start: string, end: string) {
  return pacificInRange(iso, start, end);
}

function bonusExpenseIds(report: Report): Set<string> {
  const ids = new Set<string>();
  for (const e of report.expenses || []) {
    if (e.voided_at) continue;
    if (isBonusCategory(String(e.category || ''))) ids.add(String(e.id));
  }
  return ids;
}

export function buildPayouts(
  report: Report,
  totals: BookTotals,
  ctx: BooksPayoutContext,
  money: { overview: MoneyOverviewRow[]; activityByAccount: Record<string, MoneyActivityRow[]>; snapshots?: { start?: MoneyMonthSnapshot[]; end?: MoneyMonthSnapshot[] } },
  overrides: Map<string, CommissionOverride>,
  ledgerBalances?: PersonBalance[],
): PayoutsWorkbook {
  const period = report.period;
  const tickets = ticketsFromReportSales(report.sales || [], overrides);
  const { paulId, jacobId } = mergeEmployeeIds(ctx.staff, ctx.peopleSlots);
  const frozenSet = frozenTickets(ctx.frozen);
  const bonuses = bonusExpenseIds(report);

  const earned = new Map<string, number>([
    ['paul', 0],
    ['jacob', 0],
    ['brooke', 0],
  ]);

  const paulIds: string[] = [];
  const jacobIds: string[] = [];
  const brookeIds: string[] = [];
  for (const s of ctx.staff) {
    const key = canonicalPersonKey(s.display_name, s.email);
    if (key === 'paul') paulIds.push(s.user_id);
    if (key === 'jacob') jacobIds.push(s.user_id);
    if (/\bbrooke\b/i.test(`${s.display_name} ${s.email || ''}`)) brookeIds.push(s.user_id);
  }
  if (paulId && !paulIds.includes(paulId)) paulIds.push(paulId);
  if (jacobId && !jacobIds.includes(jacobId)) jacobIds.push(jacobId);
  const brookeSlot = ctx.peopleSlots.find((p) => p.slot === 'brooke' && p.employee_id)?.employee_id;
  if (brookeSlot && !brookeIds.includes(brookeSlot)) brookeIds.push(brookeSlot);

  for (const t of tickets) {
    for (const rule of ctx.rules) {
      const amount = cutCommission(t.key, t, rule, ctx.frozen, ctx.cfg, frozenSet);
      if (amount == null) continue;
      if (paulIds.includes(rule.employee_id)) earned.set('paul', (earned.get('paul') || 0) + amount);
      if (jacobIds.includes(rule.employee_id)) earned.set('jacob', (earned.get('jacob') || 0) + amount);
      if (brookeIds.includes(rule.employee_id)) earned.set('brooke', (earned.get('brooke') || 0) + amount);
    }
  }

  const paidMonth = (empIds: string[]) => (report.payments || [])
    .filter((p) => {
      if (!empIds.includes(String(p.employee_id))) return !!0; // pragma: allowlist secret
      if (!inMonth(String(p.paid_at || ''), period.period_start, period.period_end)) return !!0; // pragma: allowlist secret
      const matchesBonus = (report.expenses || []).some((e) => !e.voided_at && bonuses.has(String(e.id))
        && Number(e.amount_cents) === Number(p.amount_cents)
        && pacificDay(e.spent_on || e.date) === pacificDay(p.paid_at));
      return !matchesBonus;
    })
    .reduce((n, p) => n + Number(p.amount_cents || 0), 0);

  const allTimeOwed = (empIds: string[]) => {
    if (ledgerBalances?.length) {
      return empIds.reduce((n, id) => n + (ledgerBalances.find((b) => b.user_id === id)?.balance || 0), 0);
    }
    return Math.max(0, empIds.reduce((n, id) => {
      const row = (report.payout_balances || []).find((b) => String(b.id) === id);
      return n + Number(row?.ending_balance_cents || 0);
    }, 0));
  };

  const commissions: CommissionPayoutLine[] = [
    {
      person: canonicalPersonLabel('paul'),
      role: 'staff',
      earned_cents: earned.get('paul') || 0,
      paid_cents: paidMonth(paulIds),
      owed_all_time_cents: allTimeOwed(paulIds),
    },
    {
      person: canonicalPersonLabel('jacob'),
      role: 'staff',
      earned_cents: earned.get('jacob') || 0,
      paid_cents: paidMonth(jacobIds),
      owed_all_time_cents: allTimeOwed(jacobIds),
    },
    {
      person: 'Brooke',
      role: 'staff',
      earned_cents: earned.get('brooke') || 0,
      paid_cents: paidMonth(brookeIds),
      owed_all_time_cents: allTimeOwed(brookeIds),
    },
  ];

  const stores = buildMoneyMonths(period.period_start, period.period_end, money.overview, money.activityByAccount, money.snapshots);
  const bankPaidTotal_cents = stores.reduce((n, s) => n + s.paid_to_steve_cents, 0);

  return {
    stores,
    bankPaidTotal_cents,
    commissions,
    commission_total_cents: (earned.get('paul') || 0) + (earned.get('jacob') || 0) + (earned.get('brooke') || 0),
    stillOwed_all_time_cents: commissions.filter((c) => c.role === 'staff').reduce((n, c) => n + c.owed_all_time_cents, 0),
    owner: {
      profit: totals.profit,
      commission: totals.commission,
      otherExpenses: totals.otherExpenses,
      ownerKeeps: totals.profit - totals.commission - totals.otherExpenses - (totals.bonus_cents || 0),
    },
  };
}
