import { PAUL_NOV_COMMISSION_TO_STEVE_NOTE, type OnlineCfg, type Rule, type TicketLike } from './payouts';
import { buildProfitSplitRows } from './profitSplitMath';

type Sale = TicketLike & { key: string; at: string };
type Expense = { voided_at: string | null; category: string; employee_id: string | null; spent_on: string; amount_cents: number };

export function ProfitSplit({
  start, end, profitCents, sales, rules, cfg, frozen, expenses, personName, money,
}: {
  start: string;
  end: string;
  profitCents: number;
  sales: Sale[];
  rules: Rule[];
  cfg: OnlineCfg;
  frozen?: Map<string, number | null> | null;
  expenses: Expense[];
  personName: (id: string) => string;
  money: (cents: number) => string;
}) {
  const { rows, pending, otherBonus } = buildProfitSplitRows({
    start, end, profitCents, sales, rules, cfg, frozen, expenses, personName,
  });
  return (
    <>
      <h3 className="rpt-section">Profit split</h3>
      <div className="rpt-rows">
        {rows.map(row => (
          <div className="rpt-line" key={row.name}>
            <span>{row.name}<small>{row.note}</small></span>
            <b>{money(row.cents)}</b>
          </div>
        ))}
      </div>
      {pending > 0 && <p className="rpt-note">{pending} sale{pending === 1 ? '' : 's'} need a cost, so {pending === 1 ? 'it is' : 'they are'} not in these shares.</p>}
      {otherBonus > 0 && <p className="rpt-note">Bonuses paid to someone else ({money(otherBonus)}) come out of Steve’s share.</p>}
      <p className="rpt-note">{PAUL_NOV_COMMISSION_TO_STEVE_NOTE}</p>
    </>
  );
}
