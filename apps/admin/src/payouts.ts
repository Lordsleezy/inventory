// Payout math, kept pure so it can be tested.
//
// Reports / owner "profit after costs":
//   item + buyer-paid shipping − channel fees − label/shipping cost − card processing − item cost
//
// Commission base (percent-of-profit / online cut):
//   gross sale + buyer-paid shipping − channel fees − label − processing − sales tax − real item cost.
// The stored merchandise price is pre-tax, so tax is added and removed once in the helper below.
//
// `cost` is a recorded unit cost or an explicitly marked collectible $0. Missing cost is null.
// `costEstimated` is retained only for legacy rows and never supplies a payout cost.
export type RuleMethod = 'percent_sale' | 'flat_ticket' | 'percent_profit';
export type Rule = { employee_id: string; method: RuleMethod; rate: number };
export type TicketLineLike = {
  sku: string;
  /** Merchandise cents for this line (pre-tax). */
  price_cents?: number | null;
  /** Resolved unit cost for this line. */
  cost_cents?: number | null;
  /** Legacy fee-adjusted ledger profit — ignored for commissions. */
  profit_cents?: number | null;
  shipping_cents?: number | null;
  channel_fee_cents?: number | null;
  ship_cost_cents?: number | null;
  processing_fee_cents?: number | null;
  tax_owed_cents?: number | null;
};
/** Per-sale Paul/Jacob percent-of-(sale−cost) override. Null/absent = use defaults. */
export type CommissionOverride = { paulPct: number; jacobPct: number };
export type TicketLike = {
  subtotal: number; cost: number | null; channel: string; at?: string;
  feeCents?: number; shipCostCents?: number; shipCostSource?: string;
  processingFeeCents?: number;
  /** Buyer-paid shipping (revenue). Not the label we bought. */
  shippingCents?: number;
  taxCollectedCents?: number;
  taxOwedCents?: number;
  // Back-compat aliases from the old eBay-only ledger.
  ebayFeeCents?: number; bakedShipCents?: number;
  costEstimated?: boolean;
  /** Prefer this when present — same cents as sale_ledger.profit_cents (fee-adjusted). */
  profitCents?: number | null;
  /** Sale lines — used for per-SKU in-store profit rate overrides. */
  lines?: TicketLineLike[];
  /** Admin per-sale commission split override (Paul / Jacob). */
  commissionOverride?: CommissionOverride | null;
  /** Rates frozen on this online ticket. Absent on a sale that is not frozen yet. */
  frozenOnline?: { paulPct: number; jacobPct: number; brookePct?: number } | null;
  /** Absorb flag frozen on the ticket. Prefer over OnlineCfg.absorbFees when set. */
  absorbFees?: boolean | null;
};
export type OnlineCfg = {
  channels: string[]; pct: number; employeeId: string | null;
  /** Jacob's share of online commission profit. Past tickets use frozenOnline instead. */
  jacobPct?: number;
  /** Brooke's share of online commission profit. Past tickets use frozenOnline instead. */
  brookePct?: number;
  /** Who fills the Paul / Jacob / Brooke per-sale override columns (store_payout_people). */
  slots?: { paul?: string | null; jacob?: string | null; brooke?: string | null };
  /** Store absorbs channel + card fees: they are not subtracted from the profit commissions are paid on. Labels still are. */
  absorbFees?: boolean;
  /** sku → employee_id → in-store percent-of-profit rate (store_payout_sku_rates). */
  skuRates?: Record<string, Record<string, number>>;
};
export const NO_ONLINE: OnlineCfg = { channels: [], pct: 0, employeeId: null };
export const isOnline = (t: TicketLike, cfg: OnlineCfg) => cfg.channels.includes((t.channel || '').toLowerCase());

/**
 * The Payouts card lists every completed sale the payout query returns.
 * Null means the row shows as Needs cost / Needs label and adds nothing to the balance.
 */
export function payoutCardIncludesSale(amount: number | null): boolean {
  return amount === null || Number.isFinite(amount);
}

/** Payout hold reason shown on the card when amount is null. */
export type PayoutHold = 'cost' | 'label';

export function payoutHoldLabel(hold: PayoutHold | null | undefined): string {
  if (hold === 'label') return 'Needs label';
  return 'Needs cost';
}

/** Why a null commission amount is held out of the owed balance. */
export function payoutHoldForTicket(
  t: TicketLike,
  needsLabel: boolean,
): PayoutHold | null {
  if (t.cost === null) return 'cost';
  // Label no longer nulls commission; keep 'label' only if amount is null for another reason
  // and the sale still lacks a purchased label (rare race before refreeze).
  if (needsLabel) return 'label';
  return null;
}

/** Phone Payouts filter tab for null-amount sale rows. */
export function pendingPayoutFilterLabel(holds: Array<PayoutHold | null | undefined>): string {
  const pending = holds.length;
  if (!pending) return 'Needs cost 0';
  const labels = holds.filter(h => h === 'label').length;
  const costs = pending - labels;
  if (labels && costs) return `Pending ${pending}`;
  if (labels) return `Needs label ${labels}`;
  return `Needs cost ${costs}`;
}

/** Short link text on the person card ("3 need label", "2 need cost", "5 pending"). */
export function pendingPayoutLinkLabel(holds: Array<PayoutHold | null | undefined>): string | null {
  const pending = holds.length;
  if (!pending) return null;
  const labels = holds.filter(h => h === 'label').length;
  const costs = pending - labels;
  if (labels && costs) return `${pending} pending`;
  if (labels) return `${labels} need label`;
  return `${costs} need cost`;
}

function ticketAbsorbFees(t: TicketLike, cfg: OnlineCfg): boolean {
  if (typeof t.absorbFees === 'boolean') return t.absorbFees;
  return !!cfg.absorbFees;
}

/** Negative cents on refund lines that undo this sale's commission. */
export function refundCommissionUndo(
  adjustments: { amount_cents: number; reason?: string | null; ticket_key?: string | null }[],
  ticketKey: string,
): number {
  return adjustments.reduce((sum, row) => {
    if (row.amount_cents >= 0 || row.ticket_key !== ticketKey) return sum;
    if (!String(row.reason || '').startsWith('Refund SKU')) return sum;
    return sum + row.amount_cents;
  }, 0);
}

/**
 * A full refund already has a negative payout line. Counting the sale commission
 * too puts that money back into the owed total.
 */
export function commissionStaysInOwed(amount: number, undoCents: number): boolean {
  return undoCents >= 0 || amount + undoCents > 0;
}

/** In-store percent-of-profit rate for one SKU and person (store_payout_sku_rates). */
export function inStoreOverrideRate(sku: string, employeeId: string, cfg: OnlineCfg): number | undefined {
  return cfg.skuRates?.[sku]?.[employeeId];
}

const channelFees = (t: TicketLike) => Math.max(0, t.feeCents ?? t.ebayFeeCents ?? 0);
/** Out-of-pocket labels on the sale row reduce profit and commission; reimbursement stays on Expenses. */
const shipCosts = (t: TicketLike) => Math.max(0, t.shipCostCents ?? t.bakedShipCents ?? 0);
const processing = (t: TicketLike) => Math.max(0, t.processingFeeCents ?? 0);
const buyerShipping = (t: TicketLike) => Math.max(0, t.shippingCents ?? 0);

/** Item price is stored pre-tax, so tax is pass-through and already outside this base. */
export function profit(t: TicketLike): number | null {
  if (t.cost === null) return null;
  return t.subtotal + buyerShipping(t) - channelFees(t) - shipCosts(t) - processing(t) - t.cost;
}

/**
 * Reports → Profit (all time) is the sum of sale profit minus eBay insertion and
 * store-subscription fees. Those fees are not on a sale row. Commissions stay on
 * the saved formula includes buyer shipping and subtracts fees, taxes and item cost. Losses are kept.
 */
export function reportProfitCents(saleProfitCents: number | null, ebayOverheadCents: number): number | null {
  if (saleProfitCents == null || !Number.isFinite(saleProfitCents)) return null;
  const overhead = Number.isFinite(ebayOverheadCents) ? Math.max(0, Math.round(ebayOverheadCents)) : 0;
  return saleProfitCents - overhead;
}

/** Live Sales day totals: never blank the whole day for one missing cost. */
export function liveSalesProfitSummary(
  tickets: Array<{ profitCents: number | null; cost: number | null }>,
): { profitCents: number; itemCostCents: number | null; pendingCost: number } {
  let pendingCost = 0;
  let profitCents = 0;
  let itemCostCents = 0;
  let missingCost = 0;
  for (const t of tickets) {
    if (t.cost === null || t.profitCents == null) pendingCost += 1;
    profitCents += t.profitCents ?? 0;
    if (t.cost === null) missingCost += 1;
    else itemCostCents += t.cost;
  }
  return {
    profitCents,
    itemCostCents: missingCost > 0 ? null : itemCostCents,
    pendingCost,
  };
}


/**
 * Commission base: item price + buyer shipping − label − cost, and (unless the store absorbs fees)
 * − channel fees − card processing.
 */
export function commissionProfit(t: TicketLike, absorbFees = false): number | null {
  if (t.cost === null) return null;
  const fees = absorbFees ? 0 : channelFees(t) + processing(t);
  return t.subtotal + buyerShipping(t) - fees - shipCosts(t) - t.cost;
}

export type CommissionMathRow = { label: string; cents: number; note?: string };
/** Line-by-line commission profit for display: every fee is listed; absorbed fees are marked and add nothing. */
export function commissionBreakdown(t: TicketLike, absorbFees: boolean): { rows: CommissionMathRow[]; base: number | null; absorbedCents: number } {
  const channel = channelFees(t), card = processing(t);
  const rows: CommissionMathRow[] = [
    { label: 'Item', cents: t.subtotal },
    { label: '+ Buyer-paid shipping', cents: buyerShipping(t) },
    { label: '− Channel / marketplace fee', cents: -channel, note: absorbFees && channel ? 'absorbed by the store' : undefined },
    { label: '− Card fee (after surcharge)', cents: -card, note: absorbFees && card ? 'absorbed by the store' : undefined },
    { label: '− Shipping label', cents: -shipCosts(t) || 0, note: shipCosts(t) > 0 && (t.channel || '').toLowerCase() === 'mercari' ? 'out-of-pocket — reimburse on Expenses' : undefined },
    { label: '− Item cost', cents: t.cost === null ? 0 : -t.cost, note: t.cost === null ? 'missing — no payout yet' : undefined },
  ];
  return { rows, base: commissionProfit(t, absorbFees), absorbedCents: absorbFees ? channel + card : 0 };
}

/** Per-line commission base when price + cost are present. */
export function lineCommissionProfit(l: TicketLineLike, absorbFees = false): number | null {
  if (l.price_cents == null || !Number.isFinite(l.price_cents)) return null;
  if (l.cost_cents == null || !Number.isFinite(l.cost_cents)) return null;
  const fees = absorbFees ? 0 : Math.max(0, l.channel_fee_cents ?? 0) + Math.max(0, l.processing_fee_cents ?? 0);
  return l.price_cents + Math.max(0, l.shipping_cents ?? 0) - fees
    - Math.max(0, l.ship_cost_cents ?? 0)
    - l.cost_cents;
}

/**
 * Channel defaults for Paul/Jacob when no per-sale override is set.
 * Online → Paul's online pct and Jacob's online pct. A frozen ticket keeps the
 * rates written when it sold. In-store → rule rates (SKU line overrides ignored here).
 */
export function defaultCommissionSplit(t: TicketLike, rules: Rule[], cfg: OnlineCfg): CommissionOverride {
  if (isOnline(t, cfg)) {
    if (t.frozenOnline) {
      return { paulPct: Number(t.frozenOnline.paulPct) || 0, jacobPct: Number(t.frozenOnline.jacobPct) || 0 };
    }
    return { paulPct: Number(cfg.pct) || 0, jacobPct: Number(cfg.jacobPct) || 0 };
  }
  const paul = rules.find(r => r.employee_id === cfg.slots?.paul);
  const jacob = rules.find(r => r.employee_id === cfg.slots?.jacob);
  return {
    paulPct: paul && paul.method === 'percent_profit' ? Number(paul.rate) || 0 : Number(paul?.rate) || 0,
    jacobPct: jacob && jacob.method === 'percent_profit' ? Number(jacob.rate) || 0 : Number(jacob?.rate) || 0,
  };
}

function onlineBrookePct(t: TicketLike, cfg: OnlineCfg): number {
  if (t.frozenOnline) return Number(t.frozenOnline.brookePct) || 0;
  return Number(cfg.brookePct) || 0;
}

/** Effective Paul/Jacob % for display (override wins). */
export function effectiveCommissionSplit(
  t: TicketLike, rules: Rule[], cfg: OnlineCfg,
): CommissionOverride & { overridden: boolean } {
  if (t.commissionOverride) {
    return { ...t.commissionOverride, overridden: true };
  }
  return { ...defaultCommissionSplit(t, rules, cfg), overridden: false };
}

function overridePayout(t: TicketLike, employeeId: string, ov: CommissionOverride, cfg: OnlineCfg): number | null {
  const p = commissionProfit(t, ticketAbsorbFees(t, cfg));
  if (p === null) return null;
  const rate = cfg.slots?.paul && employeeId === cfg.slots.paul ? ov.paulPct
    : cfg.slots?.jacob && employeeId === cfg.slots.jacob ? ov.jacobPct
    : 0;
  return Math.round(Math.max(0, p) * Number(rate) / 100);
}

/** Cents owed to this rule's person for one ticket. null = cannot be calculated (no cost). */
export function payout(t: TicketLike, rule: Rule | undefined, cfg: OnlineCfg): number | null {
  if (!rule) return null;
  if (t.cost === null) return null;
  // eBay labels still update profit when purchased (server refreeze); they do not hold commission.
  if (t.commissionOverride) {
    return overridePayout(t, rule.employee_id, t.commissionOverride, cfg);
  }
  if (isOnline(t, cfg)) {
    const p = commissionProfit(t, ticketAbsorbFees(t, cfg));
    if (p === null) return null;
    const paulPct = t.frozenOnline ? Number(t.frozenOnline.paulPct) || 0 : Number(cfg.pct) || 0;
    const jacobPct = t.frozenOnline ? Number(t.frozenOnline.jacobPct) || 0 : Number(cfg.jacobPct) || 0;
    const brookePct = onlineBrookePct(t, cfg);
    if (cfg.slots?.jacob && rule.employee_id === cfg.slots.jacob && rule.employee_id !== cfg.employeeId) {
      return Math.round(Math.max(0, p) * jacobPct / 100);
    }
    if (cfg.slots?.brooke && rule.employee_id === cfg.slots.brooke && rule.employee_id !== cfg.employeeId) {
      return Math.round(Math.max(0, p) * brookePct / 100);
    }
    if (rule.employee_id !== cfg.employeeId) return 0;
    return Math.round(Math.max(0, p) * paulPct / 100);
  }
  if (rule.method === 'flat_ticket') return Math.round(Number(rule.rate) * 100);
  if (rule.method === 'percent_profit') {
    const lines = t.lines || [];
    const touched = lines.some(l => inStoreOverrideRate(l.sku, rule.employee_id, cfg) != null);
    if (touched) {
      // Per-line rates so override SKUs can sit on a mixed ticket without changing other lines.
      const absorb = ticketAbsorbFees(t, cfg);
      const lineBases = lines.map(l => lineCommissionProfit(l, absorb));
      if (lineBases.some(b => b === null)) {
        const rates = lines.map(l => inStoreOverrideRate(l.sku, rule.employee_id, cfg) ?? Number(rule.rate));
        const p = commissionProfit(t, absorb);
        if (p === null) return null;
        if (rates.every(r => r === rates[0])) return Math.round(Math.max(0, p) * rates[0] / 100);
        return null;
      }
      return lines.reduce((n, l, i) => {
        const rate = inStoreOverrideRate(l.sku, rule.employee_id, cfg) ?? Number(rule.rate);
        return n + Math.round(Math.max(0, lineBases[i] || 0) * rate / 100);
      }, 0);
    }
    const p = commissionProfit(t, ticketAbsorbFees(t, cfg));
    return p === null ? null : Math.round(Math.max(0, p) * Number(rule.rate) / 100);
  }
  return Math.round(t.subtotal * Number(rule.rate) / 100);
}

/** Expense category that is paid as commission, in full, instead of as a reimbursement. */
export function isBonusCategory(category: string | null | undefined): boolean {
  return (category || "").trim().toLowerCase() === "bonus";
}

/** Payment note tag: count this payment against commission, not reimbursement. */
export const COMMISSION_PAYMENT_TAG = '[commission]';

/** Shown on Payouts / Books when Paul's November balance was assigned to Steve. */
export const PAUL_NOV_COMMISSION_TO_STEVE_NOTE =
  "Paul's November monthly commission (balance at Nov 30, 11:59 PM PT) was assigned to Steve. Paul's all-time owed after that date is December commission only.";

/**
 * LA calendar day Brooke's online cut shipped (migration 20261229690000).
 * Steve's weekly owed counter starts here; Payouts → All time uses every sale.
 */
export const BROOKE_COMMISSION_START_DAY = '2026-12-04';

/** Whether a sale belongs on Steve's Brooke-era commission card. */
export function saleInBrookeCommissionEra(t: { at?: string | null; frozenOnline?: { brookePct?: number } | null }): boolean {
  if (t.frozenOnline && Number(t.frozenOnline.brookePct) > 0) return !!1; // pragma: allowlist secret
  const day = payoutDay(t.at || '');
  return !!day && day >= BROOKE_COMMISSION_START_DAY;
}

/**
 * Saturday (YYYY-MM-DD, LA) that starts Steve's personal tracking week.
 * Counter on Payouts resets each Saturday; not used in Books/reports.
 */
export function steveTrackingWeekStart(day: string): string {
  const [y, m, d] = day.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d, 12));
  // UTC weekday equals LA calendar weekday for noon-Z stubs used elsewhere.
  const back = (utc.getUTCDay() + 1) % 7; // days since Saturday
  utc.setUTCDate(utc.getUTCDate() - back);
  return utc.toISOString().slice(0, 10);
}

export function steveTrackingWeekEnd(weekStart: string): string {
  const [y, m, d] = weekStart.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d, 12));
  utc.setUTCDate(utc.getUTCDate() + 6);
  return utc.toISOString().slice(0, 10);
}

/** First day of the LA calendar month for `day`. */
export function payoutMonthStart(day: string): string {
  return `${day.slice(0, 7)}-01`;
}

/** Last day of the LA calendar month for `day`. */
export function payoutMonthEnd(day: string): string {
  const [y, m] = day.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m, 0, 12)); // day 0 of next month = last of this month
  return utc.toISOString().slice(0, 10);
}

/** Display rates for Steve's remainder after Paul / Jacob / Brooke cuts. */
export function steveRemainderRateLabel(rules: Rule[], cfg: OnlineCfg): string {
  const rateFor = (slot: 'paul' | 'jacob' | 'brooke', onlineFallback: number) => {
    const id = cfg.slots?.[slot];
    const rule = id ? rules.find((r) => r.employee_id === id) : undefined;
    if (slot === 'brooke' && rule) return Number(rule.rate) || 0;
    if (rule && rule.method === 'percent_profit') return Number(rule.rate) || 0;
    return onlineFallback;
  };
  const inStoreStaff = rateFor('paul', 0) + rateFor('jacob', 0) + rateFor('brooke', 0);
  const onlineStaff = (Number(cfg.pct) || 0) + (Number(cfg.jacobPct) || 0) + (Number(cfg.brookePct) || 0);
  const inStore = Math.max(0, 100 - inStoreStaff);
  const online = Math.max(0, 100 - onlineStaff);
  return `${inStore}% in store · ${online}% online`;
}

export type SteveBrookeEraSale = {
  at: string;
  channel: string;
  detail: string;
  amount: number | null;
  ticketKey?: string;
};

export type SteveEarnedWindow = {
  /** Known remainder only; missing-cost sales are counted in pending, not here (same as staff owed). */
  earnedCents: number;
  pending: number;
  entries: SteveBrookeEraSale[];
};

/** Owner remainder (Steve) for sales in an optional day window — display only. No expenses. */
export function steveBrookeEraEarned(
  sales: { at: string; channel: string; key: string; lines?: { sku?: string }[]; frozenOnline?: { brookePct?: number } | null }[],
  amountFor: (sale: { at: string; channel: string; key: string; frozenOnline?: { brookePct?: number } | null }) => number | null,
  opts?: { fromDay?: string | null; toDayInclusive?: string | null; allTime?: boolean },
): SteveEarnedWindow {
  const allTime = opts?.allTime === true;
  // Weekly owed stays Brooke-era; All time / explicit fromDay:null includes every sale.
  const fromDay = allTime
    ? (opts?.fromDay ?? null)
    : (opts?.fromDay || BROOKE_COMMISSION_START_DAY);
  const toDay = opts?.toDayInclusive || null;
  const entries: SteveBrookeEraSale[] = [];
  let earnedCents = 0;
  let pending = 0;
  for (const sale of sales) {
    if (!allTime && !saleInBrookeCommissionEra(sale)) continue;
    const day = payoutDay(sale.at);
    if (!day) continue;
    if (fromDay && day < fromDay) continue;
    if (toDay && day > toDay) continue;
    const amount = amountFor(sale);
    const detail = (sale.lines || []).map((l) => l.sku).filter(Boolean).join(', ') || sale.key;
    entries.push({
      at: sale.at,
      channel: sale.channel,
      detail,
      amount,
      ticketKey: sale.key,
    });
    if (amount == null) {
      pending += 1;
      continue;
    }
    earnedCents += amount;
  }
  entries.sort((a, b) => b.at.localeCompare(a.at));
  return { earnedCents, pending, entries };
}

/** Keep ledger entries whose LA calendar day falls in [fromDay, toDayInclusive]. */
export function filterPayoutEntriesByDay<T extends { at: string }>(
  entries: T[],
  fromDay: string | null,
  toDayInclusive?: string | null,
): T[] {
  return entries.filter((entry) => {
    const day = payoutDay(entry.at);
    if (!day) return !!0; // pragma: allowlist secret
    if (fromDay && day < fromDay) return !!0; // pragma: allowlist secret
    if (toDayInclusive && day > toDayInclusive) return !!0; // pragma: allowlist secret
    return !!1; // pragma: allowlist secret
  });
}

export function paymentAppliesToCommission(note: string | null | undefined): boolean {
  return /\[[\s]*commission[\s]*\]/i.test(note || '');
}

export function withCommissionPaymentTag(note: string, applyToCommission: boolean): string | null {
  const cleaned = note.replace(/\[[\s]*commission[\s]*\]/ig, '').trim();
  if (!applyToCommission) return cleaned || null;
  return cleaned ? `${COMMISSION_PAYMENT_TAG} ${cleaned}` : COMMISSION_PAYMENT_TAG;
}

export function displayPaymentNote(note: string | null | undefined): string | undefined {
  if (!note) return undefined;
  const cleaned = note.replace(/\[[\s]*commission[\s]*\]/ig, '').trim();
  return cleaned || undefined;
}

/** Cents the listed profit rows sit above the headline. Positive means the headline is lower than those rows. */
export function profitHeadlineGap(parts: {
  gross: number; fees: number; ship: number; processing: number; tax: number; cost: number; profit: number;
}): number {
  return parts.gross - parts.fees - parts.ship - parts.processing - parts.tax - parts.cost - parts.profit;
}

/** Calendar day for a payout event. Expense dates are stored as YYYY-MM-DD or noon with no zone. */
export function payoutDay(at: string): string {
  const trimmed = (at || "").trim();
  const dateOnly = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed);
  if (dateOnly && (!trimmed.includes("T") || /T12:00:00$/.test(trimmed))) return dateOnly[1];
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return dateOnly?.[1] || "";
  return parsed.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
}

/** Add calendar days to a YYYY-MM-DD (noon-UTC stub, same as week helpers). */
export function addPayoutDays(day: string, delta: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d, 12));
  utc.setUTCDate(utc.getUTCDate() + delta);
  return utc.toISOString().slice(0, 10);
}

/**
 * Owed-tab Steve counter: Saturday week start, but once Jacob and Brooke are both
 * paid down (commission owed ≤ 0 and each has a payment), start the day after their
 * latest payment day so the main card zeros after a staff payout. Week/Month/All ignore this.
 */
export function steveMainCounterFromDay(opts: {
  weekStart: string;
  jacobId?: string | null;
  brookeId?: string | null;
  jacobCommissionOwed: number;
  brookeCommissionOwed: number;
  payments: { employee_id: string; paid_at: string }[];
}): string {
  const weekStart = opts.weekStart;
  const jacobId = opts.jacobId;
  const brookeId = opts.brookeId;
  if (!jacobId || !brookeId) return weekStart;
  if (opts.jacobCommissionOwed > 0 || opts.brookeCommissionOwed > 0) return weekStart;
  const lastDay = (id: string) => {
    let best: string | null = null;
    for (const payment of opts.payments) {
      if (payment.employee_id !== id) continue;
      const day = payoutDay(payment.paid_at);
      if (day && (!best || day > best)) best = day;
    }
    return best;
  };
  const jacobDay = lastDay(jacobId);
  const brookeDay = lastDay(brookeId);
  if (!jacobDay || !brookeDay) return weekStart;
  const settled = jacobDay > brookeDay ? jacobDay : brookeDay;
  const after = addPayoutDays(settled, 1);
  return after > weekStart ? after : weekStart;
}

/**
 * Unpaid reimbursements after each payment covers reimbursements outstanding that day, then commission.
 * A later expense is not prepaid by an earlier surplus.
 * Payments with `commissionOnly` (or a [commission] note) never reduce reimbursements.
 */
export function reimbursementStillOwed(
  reimbursements: { at: string; amount: number }[],
  payments: { at: string; amount: number; note?: string | null; commissionOnly?: boolean }[],
): number {
  return paymentAllocation(reimbursements, payments).reimburseOwed;
}

/**
 * How payments split between reimbursements and commission (date order).
 * Commission-tagged payments never touch reimbursements.
 */
export function paymentAllocation(
  reimbursements: { at: string; amount: number }[],
  payments: { at: string; amount: number; note?: string | null; commissionOnly?: boolean }[],
): { reimbursePaid: number; commissionPaid: number; reimburseOwed: number } {
  type Ev =
    | { day: string; kind: 0; amount: number }
    | { day: string; kind: 1; amount: number; commissionOnly: boolean };
  const events: Ev[] = [
    ...reimbursements.map((row) => ({ day: payoutDay(row.at), kind: 0 as const, amount: Math.max(0, row.amount || 0) })),
    ...payments.map((row) => ({
      day: payoutDay(row.at),
      kind: 1 as const,
      amount: Math.max(0, row.amount || 0),
      commissionOnly: !!(row.commissionOnly || paymentAppliesToCommission(row.note)),
    })),
  ].filter((row) => row.day && row.amount > 0);
  events.sort((a, b) => a.day.localeCompare(b.day) || a.kind - b.kind);
  let open = 0;
  let reimbursePaid = 0;
  let commissionPaid = 0;
  for (const row of events) {
    if (row.kind === 0) {
      open += row.amount;
      continue;
    }
    let left = row.amount;
    if (!row.commissionOnly && open > 0) {
      const toReimburse = Math.min(left, open);
      open -= toReimburse;
      reimbursePaid += toReimburse;
      left -= toReimburse;
    }
    commissionPaid += left;
  }
  return { reimbursePaid, commissionPaid, reimburseOwed: open };
}

/**
 * Steve / owner remainder after Paul / Jacob / Brooke cuts.
 * Uses the same commission-profit base as `payout` (including fee-absorb), so the
 * labeled remainder rate (e.g. 50% online vs Paul's 30%) matches dollar share.
 * Null if unsettled.
 */
export function remainingProfit(t: TicketLike, rules: Rule[], cfg: OnlineCfg): number | null {
  const absorb = ticketAbsorbFees(t, cfg);
  const p = commissionProfit(t, absorb);
  if (p === null) return null;
  const cuts = rules.map(r => payout(t, r, cfg));
  if (cuts.some(x => x === null)) return null;
  const commissions = cuts.reduce<number>((n, x) => n + (x || 0), 0);
  // Same base as staff cuts; remainder can still be negative when cuts exceed base.
  return p - commissions;
}

/** Monday (YYYY-MM-DD) for a calendar day in the store's week. */
export function ownerWeekStart(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d, 12));
  const back = (utc.getUTCDay() + 6) % 7;
  utc.setUTCDate(utc.getUTCDate() - back);
  return utc.toISOString().slice(0, 10);
}

export function ownerWeekEnd(weekStart: string): string {
  const [y, m, d] = weekStart.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d, 12));
  utc.setUTCDate(utc.getUTCDate() + 6);
  return utc.toISOString().slice(0, 10);
}

export type OwnerSaleInput = {
  at: string;
  /** Fee-adjusted profit for the sale. Null while cost is missing. */
  profitCents: number | null;
  /** Sum of commission cuts on this sale. Null while cost is missing. */
  commissionCents: number | null;
};

export type OwnerWeekRow = {
  weekStart: string;
  weekEnd: string;
  saleCount: number;
  pendingCost: number;
  profitCents: number | null;
  commissionCents: number;
  ownerCents: number | null;
};

/**
 * Owner share by week (Mon–Sun): sale profit − commissions − bonuses that week.
 * All-time owner is reportProfitCents(sum profits, ebayFees) − commissions − bonuses.
 */
export function ownerPayoutSummary(
  sales: OwnerSaleInput[],
  bonuses: { at: string; amountCents: number }[],
  ebayFeesCents = 0,
): { allTimeOwnerCents: number | null; weeks: OwnerWeekRow[] } {
  const byWeek = new Map<string, OwnerWeekRow>();
  let profitTotal: number | null = 0;
  let commissionTotal = 0;
  let bonusTotal = 0;

  const ensure = (weekStart: string): OwnerWeekRow => {
    let row = byWeek.get(weekStart);
    if (!row) {
      row = {
        weekStart,
        weekEnd: ownerWeekEnd(weekStart),
        saleCount: 0,
        pendingCost: 0,
        profitCents: 0,
        commissionCents: 0,
        ownerCents: 0,
      };
      byWeek.set(weekStart, row);
    }
    return row;
  };

  for (const sale of sales) {
    const day = payoutDay(sale.at);
    if (!day) continue;
    const row = ensure(ownerWeekStart(day));
    row.saleCount += 1;
    if (sale.profitCents == null || sale.commissionCents == null) {
      row.pendingCost += 1;
      row.profitCents = null;
      row.ownerCents = null;
      profitTotal = null;
      continue;
    }
    if (row.profitCents != null) row.profitCents += sale.profitCents;
    row.commissionCents += sale.commissionCents;
    if (row.ownerCents != null) row.ownerCents += sale.profitCents - sale.commissionCents;
    if (profitTotal != null) profitTotal += sale.profitCents;
    commissionTotal += sale.commissionCents;
  }

  for (const bonus of bonuses) {
    const day = payoutDay(bonus.at);
    if (!day || !Number.isFinite(bonus.amountCents)) continue;
    const amount = Math.max(0, bonus.amountCents);
    const row = ensure(ownerWeekStart(day));
    row.commissionCents += amount;
    if (row.ownerCents != null) row.ownerCents -= amount;
    bonusTotal += amount;
    commissionTotal += amount;
  }

  const weeks = [...byWeek.values()].sort((a, b) => b.weekStart.localeCompare(a.weekStart));
  const allTimeOwnerCents = profitTotal == null
    ? null
    : reportProfitCents(profitTotal, ebayFeesCents)! - commissionTotal;
  return { allTimeOwnerCents, weeks };
}

/** Recorded Paul/Jacob cents from sale_commissions (null amount = waiting on cost). */
export type FrozenCommissionCuts = {
  paulCents: number | null;
  jacobCents: number | null;
};

/** True when sale_commissions has at least one row for this ticket. */
export function ticketIsFrozen(
  frozen: Map<string, number | null> | undefined | null,
  ticketKey: string,
): boolean {
  if (!frozen || !ticketKey) return false;
  const prefix = `${ticketKey}|`;
  for (const k of frozen.keys()) {
    if (k.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * Frozen Paul/Jacob cuts for display. Null when the ticket is not in sale_commissions yet
 * (browser math still applies). Missing employee rows on a frozen ticket count as $0.
 */
export function frozenCutsForTicket(
  frozen: Map<string, number | null> | undefined | null,
  ticketKey: string,
  cfg: OnlineCfg,
): FrozenCommissionCuts | null {
  if (!ticketIsFrozen(frozen, ticketKey)) return null;
  const cut = (emp: string | null | undefined): number | null => {
    if (!emp || !frozen) return 0;
    const k = `${ticketKey}|${emp}`;
    return frozen.has(k) ? frozen.get(k) ?? null : 0;
  };
  return { paulCents: cut(cfg.slots?.paul), jacobCents: cut(cfg.slots?.jacob) };
}

/** Reconstruct frozen commission-profit base from recorded cuts + split %. */
export function frozenCommissionBase(
  cuts: FrozenCommissionCuts,
  paulPct: number,
  jacobPct: number,
): number | null {
  if (paulPct > 0 && cuts.paulCents != null) return Math.round(cuts.paulCents * 100 / paulPct);
  if (jacobPct > 0 && cuts.jacobCents != null) return Math.round(cuts.jacobCents * 100 / jacobPct);
  if (cuts.paulCents == null && cuts.jacobCents == null) return null;
  return (cuts.paulCents ?? 0) + (cuts.jacobCents ?? 0);
}

/** Owner share using recorded commission cuts instead of live browser math. */
export function frozenOwnerShare(t: TicketLike, cuts: FrozenCommissionCuts): number | null {
  const p = profit(t);
  if (p === null) return null;
  if (cuts.paulCents == null || cuts.jacobCents == null) return null;
  return p - cuts.paulCents - cuts.jacobCents;
}
