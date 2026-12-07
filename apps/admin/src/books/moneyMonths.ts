import { channelTitle } from './booksMath.ts';
import { pacificInRange } from './pacificDay.ts';
import type { MoneyActivityRow, StoreMoneyMonth } from './types.ts';

const MONEY_NAMES: Record<string, string> = {
  safe: 'Safe cash',
  square: 'Square',
  ebay: 'eBay',
  depop: 'Depop',
  mercari: 'Mercari',
  amazon: 'Amazon',
  tiktok: 'TikTok',
};

const ACTIVE_ACCOUNTS = ['ebay', 'depop', 'square', 'tiktok', 'amazon', 'safe'];

/** Count corrections and sales weeks are not money Steve took out. */
export function isPaidToSteve(row: MoneyActivityRow): boolean {
  if (String(row.direction || '').toLowerCase() !== 'out') return !!0; // pragma: allowlist secret
  const reason = String(row.reason || '').toLowerCase();
  if (reason === 'sales') return !!0; // pragma: allowlist secret
  if (reason === 'count_correction' || reason === 'counted') return !!0; // pragma: allowlist secret
  return !!1; // pragma: allowlist secret
}

export function isSalesActivity(row: MoneyActivityRow): boolean {
  return String(row.reason || '').toLowerCase() === 'sales';
}

export type MoneyOverviewRow = { account: string; balance_cents: number; available_cents?: number | null };
export type MoneyMonthSnapshot = { account: string; balance_cents: number };

function formatDollars(cents: number) {
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Accountant-facing reason when a platform starting balance is below zero. */
export function negativeStartBalanceNote(account: string, startCents: number, estimated: boolean): string {
  const amt = formatDollars(startCents);
  const estimateBit = estimated
    ? ' Starting balance was estimated as ending balance minus money earned plus paid to Steve, because no month-start snapshot was saved.'
    : '';
  if (account === 'ebay') {
    return `Starting balance is negative (${amt}) because shipping labels, refunds, and other eBay charges from before this month exceeded the cash eBay was holding at month start. This is not a bank overdraft.${estimateBit}`;
  }
  return `Starting balance is negative (${amt}) because platform charges from before this month exceeded the cash on hand at month start. This is not a bank overdraft.${estimateBit}`;
}

export function buildMoneyMonths(
  periodStart: string,
  periodEnd: string,
  overview: MoneyOverviewRow[],
  activityByAccount: Record<string, MoneyActivityRow[]>,
  snapshots?: { start?: MoneyMonthSnapshot[]; end?: MoneyMonthSnapshot[] },
): StoreMoneyMonth[] {
  const stores: StoreMoneyMonth[] = [];
  for (const acct of ACTIVE_ACCOUNTS) {
    const rows = (activityByAccount[acct] || []).filter((r) => pacificInRange(r.at, periodStart, periodEnd));
    const moneyEarned = rows.filter(isSalesActivity).reduce((n, r) => n + Number(r.amount_cents || 0), 0);
    const payoutRows = rows.filter(isPaidToSteve);
    const paidToSteve = payoutRows.reduce((n, r) => n + Math.abs(Number(r.amount_cents || 0)), 0);
    const ov = overview.find((o) => o.account === acct);
    const snapEnd = snapshots?.end?.find((s) => s.account === acct);
    const snapStart = snapshots?.start?.find((s) => s.account === acct);
    const endBal = snapEnd?.balance_cents ?? ov?.balance_cents ?? null;
    const startFromSnap = snapStart?.balance_cents ?? null;
    const startBal = startFromSnap ?? (endBal == null ? null : endBal - moneyEarned + paidToSteve);
    const startEstimated = startFromSnap == null && startBal != null;
    const parts: string[] = [];
    if (startBal != null && startBal < 0) {
      parts.push(negativeStartBalanceNote(acct, startBal, startEstimated));
    }
    if (acct === 'ebay') {
      parts.push(ov?.available_cents != null
        ? `Available to withdraw now ${formatDollars(ov.available_cents)}. Ending balance includes funds on hold. Old personal eBay account is unlinked from Floor.`
        : 'Ending balance is platform funds (available + on hold). Old personal eBay account is unlinked from Floor.');
    } else if (acct === 'depop' && paidToSteve === 0) {
      parts.push('No Depop payout to Steve recorded in this period.');
    }
    const note = parts.length ? parts.join(' ') : undefined;
    stores.push({
      account: acct,
      label: MONEY_NAMES[acct] || channelTitle(acct),
      start_balance_cents: startBal,
      start_balance_estimated: startEstimated,
      money_earned_cents: moneyEarned,
      paid_to_steve_cents: paidToSteve,
      end_balance_cents: endBal,
      end_balance_estimated: snapEnd == null && endBal != null,
      available_cents: ov?.available_cents ?? null,
      note,
      transfers: payoutRows.map((row) => ({
        ...row,
        amount_cents: Math.abs(Number(row.amount_cents || 0)),
      })),
    });
  }
  return stores.filter((s) => s.money_earned_cents || s.paid_to_steve_cents || s.end_balance_cents || s.start_balance_cents);
}
