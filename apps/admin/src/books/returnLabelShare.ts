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

/**
 * Commission clawed back when refunded sales come out of Profits.
 * Only people who earn online commission (Paul / Jacob / Brooke) share this —
 * Steve does not earn that rate, so he gets $0 here. Leftover % goes nowhere;
 * amounts are split only among active staff rates and renormalized to 100%.
 */
export function splitStaffRefundCents(totalCents: number, rates: ReturnLabelRates = DEFAULT_RETURN_LABEL_RATES) {
  const total = Math.max(0, Math.round(totalCents || 0));
  const staffPct = Math.max(0, rates.paul + rates.jacob + rates.brooke);
  if (!total || !staffPct) {
    return { total, paul: 0, jacob: 0, brooke: 0, steve: 0 };
  }
  const paul = Math.round(total * rates.paul / staffPct);
  const jacob = Math.round(total * rates.jacob / staffPct);
  const brooke = total - paul - jacob;
  return { total, paul, jacob, brooke, steve: 0 };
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
  const refunds = splitStaffRefundCents(refundTotalCents, rates);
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

/**
 * Drop Brooke from return splits when she earned no commission this period
 * (she wasn't on the rate yet). Her former % folds into Steve's leftover labels.
 */
export function ratesForPeriod(rates: ReturnLabelRates, brookeEarnedCents: number): ReturnLabelRates {
  if (brookeEarnedCents > 0) return rates;
  return { paul: rates.paul, jacob: rates.jacob, brooke: 0 };
}

export function onlineRatesFromCfg(cfg: { pct?: number; jacobPct?: number; brookePct?: number } | null | undefined): ReturnLabelRates {
  const paul = Number(cfg?.pct) || 0;
  const jacob = Number(cfg?.jacobPct) || 0;
  const brooke = Number(cfg?.brookePct) || 0;
  if (paul || jacob || brooke) return { paul, jacob, brooke };
  return { ...DEFAULT_RETURN_LABEL_RATES };
}
