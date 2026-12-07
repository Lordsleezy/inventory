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
