/** Online commission rates that also share seller-paid return labels. */
export type ReturnLabelRates = {
  paul: number;
  jacob: number;
  brooke: number;
};

export const DEFAULT_RETURN_LABEL_RATES: ReturnLabelRates = {
  paul: 30,
  jacob: 10,
  brooke: 10,
};

export function steveReturnLabelPct(rates: ReturnLabelRates): number {
  return Math.max(0, 100 - rates.paul - rates.jacob - rates.brooke);
}

/** Dec 2026+: Steve 50% (Paul 30 / Jacob 10 / Brooke 10). Before that Steve 70% (Paul 30). */
export const STEVE_50_PCT_START = '2026-12-01';

/**
 * Steve's residual % of the same commission base staff earn from
 * (Paul/Jacob/Brooke %). Staff earned $X at their combined rate → Steve's share scales to his residual %.
 */
export function steveOwnerShareCents(
  staffEarnedTotalCents: number,
  rates: ReturnLabelRates = DEFAULT_RETURN_LABEL_RATES,
): number {
  const staffRates = rates.paul + rates.jacob + rates.brooke;
  const steveRate = steveReturnLabelPct(rates);
  if (staffRates <= 0 || steveRate <= 0) return 0;
  return Math.round(Math.max(0, Number(staffEarnedTotalCents) || 0) * steveRate / staffRates);
}

/**
 * Period-aware owner share of the commission base.
 * Nov 2026 and earlier: Steve 70% vs Paul's 30%. From Dec 2026: residual after cfg staff rates (50%).
 */
export function steveOwnerShareForPeriod(
  periodStart: string,
  paulEarnedCents: number,
  staffEarnedTotalCents: number,
  rates: ReturnLabelRates = DEFAULT_RETURN_LABEL_RATES,
): { cents: number; rate_pct: number } {
  const day = String(periodStart || '').slice(0, 10);
  if (!day || day < STEVE_50_PCT_START) {
    const paulRate = 30;
    const steveRate = 70;
    return {
      cents: Math.round(Math.max(0, Number(paulEarnedCents) || 0) * steveRate / paulRate),
      rate_pct: steveRate,
    };
  }
  return {
    cents: steveOwnerShareCents(staffEarnedTotalCents, rates),
    rate_pct: steveReturnLabelPct(rates),
  };
}

/** Split a seller-paid return label across Paul / Jacob / Brooke / Steve. */
export function splitReturnLabelCents(totalCents: number, rates: ReturnLabelRates = DEFAULT_RETURN_LABEL_RATES) {
  const total = Math.max(0, Math.round(totalCents || 0));
  const paul = Math.round(total * rates.paul / 100);
  const jacob = Math.round(total * rates.jacob / 100);
  const brooke = Math.round(total * rates.brooke / 100);
  const steve = total - paul - jacob - brooke;
  return {
    total,
    paul,
    jacob,
    brooke,
    steve,
    rates: {
      paul: rates.paul,
      jacob: rates.jacob,
      brooke: rates.brooke,
      steve: steveReturnLabelPct(rates),
    },
  };
}

export type PersonReturnCost = {
  person: 'Paul' | 'Jacob' | 'Brooke' | 'Steve';
  return_label_cents: number;
  /** Online-rate share of refund dollars taken in Profits (what that person lost when those sales came out). */
  return_refund_cents: number;
  total_cents: number;
};

/** Per-person return labels + refund-share for Payouts / Returns footers. */
export function personReturnCosts(
  labelTotalCents: number,
  refundTotalCents: number,
  rates: ReturnLabelRates = DEFAULT_RETURN_LABEL_RATES,
): PersonReturnCost[] {
  const labels = splitReturnLabelCents(labelTotalCents, rates);
  const refunds = splitReturnLabelCents(refundTotalCents, rates);
  return ([
    ['Paul', labels.paul, refunds.paul],
    ['Jacob', labels.jacob, refunds.jacob],
    ['Brooke', labels.brooke, refunds.brooke],
    ['Steve', labels.steve, refunds.steve],
  ] as const).map(([person, return_label_cents, return_refund_cents]) => ({
    person,
    return_label_cents,
    return_refund_cents,
    total_cents: return_label_cents + return_refund_cents,
  }));
}

export function onlineRatesFromCfg(cfg: { pct?: number; jacobPct?: number; brookePct?: number } | null | undefined): ReturnLabelRates {
  const paul = Number(cfg?.pct) || 0;
  const jacob = Number(cfg?.jacobPct) || 0;
  const brooke = Number(cfg?.brookePct) || 0;
  if (paul || jacob || brooke) return { paul, jacob, brooke };
  return { ...DEFAULT_RETURN_LABEL_RATES };
}
