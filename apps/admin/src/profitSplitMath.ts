import { isBonusCategory, payout, payoutDay, ticketIsFrozen, type OnlineCfg, type Rule, type TicketLike } from './payouts.ts';

export type ProfitSplitSale = TicketLike & { key: string; at: string };
export type ProfitSplitExpense = {
  voided_at: string | null;
  category: string;
  employee_id: string | null;
  spent_on: string;
  amount_cents: number;
};

export type ProfitSplitRow = { name: string; note: string; cents: number };

/** Commission + owner rows for Numbers → Profit. Always includes Brooke when she has a slot or online %. */
export function buildProfitSplitRows(opts: {
  start: string;
  end: string;
  profitCents: number;
  sales: ProfitSplitSale[];
  rules: Rule[];
  cfg: OnlineCfg;
  frozen?: Map<string, number | null> | null;
  expenses: ProfitSplitExpense[];
  personName: (id: string) => string;
}): { rows: ProfitSplitRow[]; pending: number; otherBonus: number } {
  const { start, end, profitCents, sales, rules, cfg, frozen, expenses, personName } = opts;
  const jacobId = cfg.slots?.jacob || '';
  const paulId = cfg.slots?.paul || '';
  const brookeId = cfg.slots?.brooke || '';
  const jacobRule = rules.find(r => r.employee_id === jacobId);
  const paulRule = rules.find(r => r.employee_id === paulId);
  // Brooke may only have an online pct (no in-store rule). Build a synthetic rule so
  // payout() can resolve her online share the same way Payouts does.
  const brookeRule =
    rules.find(r => r.employee_id === brookeId)
    || (brookeId && Number(cfg.brookePct) > 0
      ? { employee_id: brookeId, method: 'percent_profit' as const, rate: 0 }
      : undefined);

  let jacob = 0;
  let paul = 0;
  let brooke = 0;
  let pending = 0;
  for (const sale of sales) {
    const day = payoutDay(sale.at);
    if (!day || day < start || day >= end) continue;
    const cut = (rule: Rule | undefined) => {
      if (!rule) return 0;
      if (ticketIsFrozen(frozen, sale.key)) {
        const key = `${sale.key}|${rule.employee_id}`;
        return frozen?.has(key) ? frozen.get(key) ?? null : 0;
      }
      return payout(sale, rule, cfg);
    };
    const parts = [cut(jacobRule), cut(paulRule), cut(brookeRule)];
    if (sale.cost === null || parts.some(part => part === null)) { pending += 1; continue; }
    jacob += parts[0] || 0;
    paul += parts[1] || 0;
    brooke += parts[2] || 0;
  }

  let jacobBonus = 0;
  let paulBonus = 0;
  let brookeBonus = 0;
  let otherBonus = 0;
  for (const expense of expenses) {
    if (expense.voided_at || !isBonusCategory(expense.category)) continue;
    if (expense.spent_on < start || expense.spent_on >= end) continue;
    if (expense.employee_id === jacobId) jacobBonus += expense.amount_cents;
    else if (expense.employee_id === paulId) paulBonus += expense.amount_cents;
    else if (brookeId && expense.employee_id === brookeId) brookeBonus += expense.amount_cents;
    else otherBonus += expense.amount_cents;
  }
  jacob += jacobBonus;
  paul += paulBonus;
  brooke += brookeBonus;
  const steve = profitCents - jacob - paul - brooke - otherBonus;

  const jacobNote = jacobRule
    ? `${jacobRule.rate}% in store · ${cfg.jacobPct || 0}% online`
    : 'Commission';
  const paulNote = `${paulRule ? `${paulRule.rate}% in store` : 'In store'} · ${cfg.pct}% online`;
  const brookeNote = brookeRule
    ? `${Number(brookeRule.rate) || 0}% in store · ${cfg.brookePct || 0}% online`
    : `${cfg.brookePct || 0}% online`;

  return {
    pending,
    otherBonus,
    rows: [
      { name: personName(jacobId) || 'Jacob', note: jacobNote, cents: jacob },
      { name: personName(paulId) || 'Paul', note: paulNote, cents: paul },
      { name: personName(brookeId) || 'Brooke', note: brookeNote, cents: brooke },
      {
        name: 'Steve',
        note: cfg.absorbFees
          ? 'After commissions. Marketplace fees stay with the store on absorbed sales.'
          : 'After commissions. Marketplace fees already reduce commission profit on new sales.',
        cents: steve,
      },
    ],
  };
}
